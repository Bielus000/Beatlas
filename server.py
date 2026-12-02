"""
Servidor HTTP + API REST + SQLite per a la Plataforma Musical de 4 Capes.
Implementa:
- Persistència local en SQLite (data/sonarmap.db) carregada des de data/seed_data.json
- Motor de Reviews amb Verificació Anti-Trolls (distància vectorial coseno)
- Reputació per Territori (Karma) i recàlcul dinàmic de coordenades (X, Y)
- Recàlcul automàtic de la posició de l'avatar d'usuari
- Privacitat independent (show_my_avatar / see_other_avatars)
- Cercador d'Afinitat vs Contrast i Xat Contextual amb compartició de pistes
"""

from __future__ import annotations

import argparse
import base64
import binascii
from contextlib import contextmanager
import gzip
import hashlib
import hmac
import ipaddress
import json
import math
import mimetypes
import os
import re
import secrets
import sqlite3
import socket
import threading
import unicodedata
import uuid
from datetime import datetime, timedelta, timezone
from http.cookies import CookieError, SimpleCookie
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Iterator
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, unquote, urlencode, urlparse
from urllib.request import Request, urlopen

from etl.generate_map import GENRE_ORDER, build_seed_data, cosine_similarity, project_vector_to_2d
from etl.musicbrainz import (
    MusicBrainzError,
    MusicBrainzInputError,
    fetch_artist_discography,
    is_valid_mbid,
    search_artists,
    validate_config as validate_musicbrainz_config,
)

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
PUBLIC_DIR = ROOT_DIR / "public"
DB_PATH = DATA_DIR / "sonarmap.db"
SEED_PATH = DATA_DIR / "seed_data.json"

SEED_PROFILE_ID = "00000000-0000-4000-8000-000000000001"
ANTI_TROLL_COSINE_THRESHOLD = 0.22  # Si la similitud coseno cau per sota, entra en quarantena
MAX_BOOTSTRAP_TRACKS_PER_ARTIST = 4
MAX_PROFILE_IMAGE_BYTES = 4 * 1024 * 1024
MAX_PROFILE_IMAGE_REQUEST_BYTES = 6 * 1024 * 1024
SESSION_COOKIE_NAME = "sonarmap_session"
SESSION_LIFETIME = timedelta(days=14)
PASSWORD_HASH_ITERATIONS = 600_000
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_]{3,24}$")
CATALOG_SYNC_LOCK = threading.Lock()
CATALOG_SYNC_STATUS: dict[str, Any] = {
    "running": False,
    "total": 0,
    "processed": 0,
    "artists_imported": 0,
    "tracks_imported": 0,
    "current_artist": "",
    "skipped": [],
    "errors": [],
}
CATALOG_IMAGE_CACHE: dict[tuple[str, str], str | None] = {}
CATALOG_IMAGE_CACHE_LOCK = threading.Lock()


class CatalogImageError(Exception):
    """A public artwork provider could not return a usable response."""


def _normalized_catalog_name(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).casefold()
    return re.sub(r"[^\w]+", " ", normalized).strip()


def _fetch_catalog_json(url: str) -> dict[str, Any]:
    request = Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "BEATLAS/1.0 (local music discovery app)",
        },
    )
    try:
        with urlopen(request, timeout=4) as response:
            response_body = response.read(1_000_001)
            if len(response_body) > 1_000_000:
                raise CatalogImageError("El proveïdor d'imatges ha retornat massa dades.")
            payload = json.loads(response_body.decode("utf-8"))
    except HTTPError as error:
        error.close()
        if error.code == 404:
            return {}
        raise CatalogImageError(f"El proveïdor d'imatges ha respost amb HTTP {error.code}.") from error
    except (URLError, TimeoutError) as error:
        raise CatalogImageError("No s'ha pogut connectar amb el proveïdor d'imatges.") from error
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise CatalogImageError("El proveïdor d'imatges ha retornat una resposta no vàlida.") from error
    if not isinstance(payload, dict):
        raise CatalogImageError("El proveïdor d'imatges ha retornat una resposta inesperada.")
    return payload


def _artist_image_url(name: str) -> str | None:
    names = [name]
    qualified_name = re.sub(r"\s*\([^)]*\)\s*$", "", name).strip()
    if qualified_name and qualified_name != name:
        names.append(qualified_name)
    for candidate in names:
        query = urlencode(
            {
                "action": "query",
                "titles": candidate,
                "prop": "pageimages",
                "format": "json",
                "pithumbsize": 800,
                "redirects": 1,
            }
        )
        payload = _fetch_catalog_json(f"https://en.wikipedia.org/w/api.php?{query}")
        pages = payload.get("query", {}).get("pages", {})
        if not isinstance(pages, dict):
            raise CatalogImageError("Wikipedia ha retornat una resposta d'imatges no vàlida.")
        for page in pages.values():
            if not isinstance(page, dict):
                continue
            if _normalized_catalog_name(str(page.get("title", ""))) != _normalized_catalog_name(candidate):
                continue
            thumbnail = page.get("thumbnail")
            image_url = thumbnail.get("source") if isinstance(thumbnail, dict) else None
            image_host = urlparse(image_url).hostname if isinstance(image_url, str) else None
            if image_host in {"thumb.wikimedia.org", "upload.wikimedia.org"}:
                return image_url
    return None


def _track_image_url(title: str, artist_name: str) -> str | None:
    query = urlencode(
        {
            "term": f"{artist_name} {title}",
            "entity": "song",
            "limit": 8,
            "country": "US",
        }
    )
    payload = _fetch_catalog_json(f"https://itunes.apple.com/search?{query}")
    results = payload.get("results", [])
    if not isinstance(results, list):
        raise CatalogImageError("El proveïdor d'imatges ha retornat una resposta no vàlida.")
    for result in results:
        if not isinstance(result, dict):
            continue
        if (
            _normalized_catalog_name(str(result.get("trackName", ""))) != _normalized_catalog_name(title)
            or _normalized_catalog_name(str(result.get("artistName", ""))) != _normalized_catalog_name(artist_name)
        ):
            continue
        image_url = result.get("artworkUrl100")
        image_host = urlparse(image_url).hostname if isinstance(image_url, str) else None
        if image_host and image_host.endswith(".mzstatic.com"):
            return re.sub(
                r"/\d+x\d+bb\.(?:jpg|jpeg|png)$",
                "/600x600bb.jpg",
                image_url,
                count=1,
                flags=re.IGNORECASE,
            )
    return None


def get_catalog_image_url(kind: str, mbid: str) -> str | None:
    cache_key = (kind, mbid)
    with CATALOG_IMAGE_CACHE_LOCK:
        if cache_key in CATALOG_IMAGE_CACHE:
            return CATALOG_IMAGE_CACHE[cache_key]

    with get_conn() as conn:
        if kind == "artist":
            row = conn.execute("SELECT name FROM artists WHERE mbid = ?", (mbid,)).fetchone()
            image_url = _artist_image_url(row["name"]) if row else None
        elif kind == "track":
            row = conn.execute(
                "SELECT title, artist_name FROM tracks WHERE mbid = ?", (mbid,)
            ).fetchone()
            image_url = _track_image_url(row["title"], row["artist_name"]) if row else None
        else:
            raise ValueError("Tipus d'imatge de catàleg no vàlid.")

    with CATALOG_IMAGE_CACHE_LOCK:
        CATALOG_IMAGE_CACHE[cache_key] = image_url
        if len(CATALOG_IMAGE_CACHE) > 512:
            CATALOG_IMAGE_CACHE.pop(next(iter(CATALOG_IMAGE_CACHE)))
    return image_url


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _update_catalog_sync(**updates: Any) -> None:
    with CATALOG_SYNC_LOCK:
        CATALOG_SYNC_STATUS.update(updates)


def get_catalog_sync_status() -> dict[str, Any]:
    with CATALOG_SYNC_LOCK:
        return {
            **CATALOG_SYNC_STATUS,
            "skipped": list(CATALOG_SYNC_STATUS["skipped"]),
            "errors": list(CATALOG_SYNC_STATUS["errors"]),
        }


def import_musicbrainz_artist(
    artist_mbid: str,
    genre_id: str | None = None,
    allow_create: bool = True,
    artist_data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    artist, releases = fetch_artist_discography(artist_mbid, artist_data)
    artist_name = (artist.get("name") or "").strip()
    if not artist_name:
        raise MusicBrainzError("MusicBrainz no ha proporcionat el nom de l'artista.")

    with get_conn() as conn:
        linked = conn.execute(
            "SELECT internal_artist_mbid FROM musicbrainz_artist_links WHERE musicbrainz_mbid = ?",
            (artist_mbid,),
        ).fetchone()
        if linked:
            internal_mbid = linked["internal_artist_mbid"]
        else:
            existing = [
                row
                for row in conn.execute("SELECT mbid, name FROM artists").fetchall()
                if row["name"].casefold() == artist_name.casefold()
            ]
            if len(existing) > 1:
                raise MusicBrainzInputError(
                    f"Hi ha més d'un artista local anomenat «{artist_name}»; cal resoldre l'ambigüitat."
                )
            if existing:
                internal_mbid = existing[0]["mbid"]
            else:
                if not allow_create:
                    raise MusicBrainzInputError("No s'ha trobat una coincidència local inequívoca.")
                valid_genre = conn.execute(
                    "SELECT id FROM genres WHERE id = ? AND layer = 1",
                    (genre_id,),
                ).fetchone()
                if not valid_genre:
                    raise MusicBrainzInputError("Tria un gènere principal vàlid per a l'artista nou.")
                if artist_mbid in {row["mbid"] for row in conn.execute("SELECT mbid FROM artists")}:
                    raise MusicBrainzInputError("L'identificador de l'artista ja està ocupat al catàleg.")
                genre_vector = [1.0 if genre == genre_id else 0.0 for genre in GENRE_ORDER]
                coord_x, coord_y = project_vector_to_2d(
                    genre_vector, jitter_seed=f"musicbrainz-artist:{artist_mbid}", jitter_amp=58.0
                )
                area = artist.get("area") or artist.get("begin-area") or {}
                lifespan = artist.get("life-span") or {}
                begin_date = lifespan.get("begin") or ""
                year_match = re.match(r"^(\d{4})", begin_date)
                formed_year = int(year_match.group(1)) if year_match else None
                internal_mbid = artist_mbid
                conn.execute(
                    """
                    INSERT INTO artists (
                        mbid, name, bio, origin_country, formed_year, primary_genre_id,
                        primary_subgenre_id, coord_x, coord_y, genre_vector, bpm_avg,
                        energy_avg, popularity
                    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL)
                    """,
                    (
                        internal_mbid,
                        artist_name,
                        None,
                        artist.get("country") or area.get("name"),
                        formed_year,
                        genre_id,
                        coord_x,
                        coord_y,
                        json.dumps(genre_vector),
                    ),
                )

            conn.execute(
                """
                INSERT INTO musicbrainz_artist_links (internal_artist_mbid, musicbrainz_mbid, synced_at)
                VALUES (?, ?, ?)
                """,
                (internal_mbid, artist_mbid, utc_now().isoformat()),
            )

        artist_row = conn.execute(
            "SELECT * FROM artists WHERE mbid = ?", (internal_mbid,)
        ).fetchone()
        if not artist_row:
            raise MusicBrainzError("No s'ha trobat l'artista local associat a MusicBrainz.")

        artist_vector = json.loads(artist_row["genre_vector"])
        track_rows = []
        imported_count = 0
        for release in releases:
            release_id = release.get("id") or artist_mbid
            date_match = re.match(r"^(\d{4})", release.get("date", ""))
            release_year = int(date_match.group(1)) if date_match else 0
            for track in release["tracks"]:
                occurrence = (
                    f"{track['recording_mbid']}:{release_id}:"
                    f"{track['medium_position']}:{track['track_position']}"
                )
                track_mbid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"sonarmap:musicbrainz:{occurrence}"))
                projected_x, projected_y = project_vector_to_2d(
                    artist_vector,
                    artist_row["primary_subgenre_id"],
                    f"musicbrainz-track:{occurrence}",
                    jitter_amp=40.0,
                )
                track_x = round(projected_x * 0.78 + artist_row["coord_x"] * 0.22, 2)
                track_y = round(projected_y * 0.78 + artist_row["coord_y"] * 0.22, 2)
                track_rows.append(
                    (
                        track_mbid,
                        internal_mbid,
                        artist_name,
                        track["title"],
                        release["title"],
                        release_year,
                        artist_row["primary_genre_id"],
                        artist_row["primary_subgenre_id"],
                        json.dumps({"producer": None, "source": "MusicBrainz", "recording_mbid": track["recording_mbid"]}),
                        track_x,
                        track_y,
                        json.dumps(artist_vector),
                        None,
                        None,
                    )
                )
                imported_count += 1

        conn.executemany(
            """
            INSERT INTO tracks (
                mbid, artist_mbid, artist_name, title, album, year, primary_genre_id,
                primary_subgenre_id, credits_json, coord_x, coord_y, genre_vector, bpm, energy
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(mbid) DO UPDATE SET
                artist_mbid = excluded.artist_mbid,
                artist_name = excluded.artist_name,
                title = excluded.title,
                album = excluded.album,
                year = excluded.year,
                primary_genre_id = excluded.primary_genre_id,
                primary_subgenre_id = excluded.primary_subgenre_id,
                credits_json = excluded.credits_json,
                coord_x = excluded.coord_x,
                coord_y = excluded.coord_y,
                genre_vector = excluded.genre_vector
            """,
            track_rows,
        )
        conn.execute(
            "UPDATE musicbrainz_artist_links SET synced_at = ? WHERE musicbrainz_mbid = ?",
            (utc_now().isoformat(), artist_mbid),
        )

    return {
        "artist_mbid": internal_mbid,
        "artist_name": artist_name,
        "release_count": len(releases),
        "track_count": imported_count,
    }


def _run_existing_catalog_sync() -> None:
    try:
        with get_conn() as conn:
            artists = conn.execute(
                """
                SELECT a.mbid, a.name FROM artists a
                LEFT JOIN musicbrainz_artist_links m ON m.internal_artist_mbid = a.mbid
                WHERE m.internal_artist_mbid IS NULL
                ORDER BY a.name
                """
            ).fetchall()
        _update_catalog_sync(total=len(artists), current_artist="")

        for row in artists:
            name = row["name"]
            _update_catalog_sync(current_artist=name)
            try:
                candidates = [
                    result
                    for result in search_artists(name, limit=25)
                    if result["name"].casefold() == name.casefold()
                ]
                if len(candidates) != 1:
                    with CATALOG_SYNC_LOCK:
                        CATALOG_SYNC_STATUS["skipped"].append(
                            f"{name}: coincidència absent o ambigua"
                        )
                else:
                    result = import_musicbrainz_artist(
                        candidates[0]["id"], allow_create=False, artist_data=candidates[0]
                    )
                    with CATALOG_SYNC_LOCK:
                        CATALOG_SYNC_STATUS["artists_imported"] += 1
                        CATALOG_SYNC_STATUS["tracks_imported"] += result["track_count"]
            except (MusicBrainzError, sqlite3.Error, ValueError, TypeError, KeyError) as error:
                with CATALOG_SYNC_LOCK:
                    CATALOG_SYNC_STATUS["errors"].append(f"{name}: {error}")
            finally:
                with CATALOG_SYNC_LOCK:
                    CATALOG_SYNC_STATUS["processed"] += 1
    finally:
        _update_catalog_sync(running=False, current_artist="")


def start_existing_catalog_sync() -> dict[str, Any]:
    validate_musicbrainz_config()
    already_running = False
    with CATALOG_SYNC_LOCK:
        if CATALOG_SYNC_STATUS["running"]:
            already_running = True
        else:
            CATALOG_SYNC_STATUS.update(
                {
                    "running": True,
                    "total": 0,
                    "processed": 0,
                    "artists_imported": 0,
                    "tracks_imported": 0,
                    "current_artist": "",
                    "skipped": [],
                    "errors": [],
                }
            )
    if already_running:
        return get_catalog_sync_status()
    threading.Thread(target=_run_existing_catalog_sync, daemon=True).start()
    return get_catalog_sync_status()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_HASH_ITERATIONS
    )
    return f"pbkdf2_sha256${PASSWORD_HASH_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded_hash: str) -> bool:
    try:
        algorithm, iterations, salt_hex, digest_hex = encoded_hash.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations)
        )
    except (AttributeError, TypeError, ValueError):
        return False
    return hmac.compare_digest(actual, expected)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def init_db(force_reseed: bool = False) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not SEED_PATH.exists():
        payload = build_seed_data()
        SEED_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    seed = json.loads(SEED_PATH.read_text(encoding="utf-8"))

    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS genres (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                parent_id TEXT,
                layer INTEGER NOT NULL,
                color_hex TEXT NOT NULL,
                center_x REAL NOT NULL,
                center_y REAL NOT NULL,
                spread_radius REAL NOT NULL,
                description TEXT
            );
            CREATE TABLE IF NOT EXISTS artists (
                mbid TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                bio TEXT,
                origin_country TEXT,
                formed_year INTEGER,
                primary_genre_id TEXT,
                primary_subgenre_id TEXT,
                coord_x REAL NOT NULL,
                coord_y REAL NOT NULL,
                genre_vector TEXT NOT NULL,
                bpm_avg REAL,
                energy_avg REAL,
                popularity INTEGER
            );
            CREATE TABLE IF NOT EXISTS musicbrainz_artist_links (
                internal_artist_mbid TEXT PRIMARY KEY,
                musicbrainz_mbid TEXT NOT NULL UNIQUE,
                synced_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tracks (
                mbid TEXT PRIMARY KEY,
                artist_mbid TEXT NOT NULL,
                artist_name TEXT NOT NULL,
                title TEXT NOT NULL,
                album TEXT NOT NULL,
                year INTEGER NOT NULL,
                primary_genre_id TEXT,
                primary_subgenre_id TEXT,
                credits_json TEXT NOT NULL,
                coord_x REAL NOT NULL,
                coord_y REAL NOT NULL,
                genre_vector TEXT NOT NULL,
                bpm REAL,
                energy REAL
            );
            CREATE TABLE IF NOT EXISTS artist_edges (
                source_mbid TEXT NOT NULL,
                target_mbid TEXT NOT NULL,
                weight REAL NOT NULL,
                shared_listeners INTEGER DEFAULT 0,
                PRIMARY KEY (source_mbid, target_mbid)
            );
            CREATE TABLE IF NOT EXISTS profiles (
                id TEXT PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                display_name TEXT,
                email TEXT,
                location TEXT,
                bio TEXT,
                pronouns TEXT,
                avatar_config TEXT NOT NULL,
                ui_theme TEXT NOT NULL,
                pos_x REAL NOT NULL,
                pos_y REAL NOT NULL,
                taste_vector TEXT NOT NULL,
                karma_by_genre TEXT NOT NULL,
                privacy_settings TEXT NOT NULL,
                featured_tracks TEXT NOT NULL,
                watchlist_tracks TEXT NOT NULL,
                is_me INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS auth_users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                onboarding_complete INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS auth_sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions(user_id);
            CREATE TABLE IF NOT EXISTS reviews (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                target_mbid TEXT NOT NULL,
                target_type TEXT NOT NULL,
                rating INTEGER NOT NULL,
                proposed_tags TEXT NOT NULL,
                content TEXT NOT NULL,
                production_notes TEXT,
                is_verified INTEGER NOT NULL,
                status TEXT NOT NULL,
                vector_distance REAL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS follows (
                follower_id TEXT NOT NULL,
                following_id TEXT NOT NULL,
                PRIMARY KEY (follower_id, following_id)
            );
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                sender_id TEXT NOT NULL,
                receiver_id TEXT NOT NULL,
                content TEXT NOT NULL,
                context_track_mbid TEXT,
                context_artist_mbid TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS forum_posts (
                id TEXT PRIMARY KEY,
                author_id TEXT NOT NULL,
                category TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS forum_comments (
                id TEXT PRIMARY KEY,
                post_id TEXT NOT NULL,
                author_id TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS forum_votes (
                post_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                PRIMARY KEY (post_id, user_id)
            );
            """
        )

        auth_user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(auth_users)")}
        if "onboarding_complete" not in auth_user_columns:
            conn.execute(
                "ALTER TABLE auth_users ADD COLUMN onboarding_complete INTEGER NOT NULL DEFAULT 0"
            )

        existing = conn.execute("SELECT COUNT(*) FROM genres").fetchone()[0]
        if existing > 0 and not force_reseed:
            return

        if force_reseed:
            for tbl in ("auth_sessions", "auth_users", "forum_votes", "forum_comments", "forum_posts", "messages", "follows", "reviews", "profiles", "artist_edges", "tracks", "musicbrainz_artist_links", "artists", "genres"):
                conn.execute(f"DELETE FROM {tbl}")

        conn.executemany(
            "INSERT INTO genres VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    g["id"],
                    g["name"],
                    g.get("parent_id"),
                    g["layer"],
                    g["color_hex"],
                    g["center_x"],
                    g["center_y"],
                    g["spread_radius"],
                    g.get("description", ""),
                )
                for g in seed["genres"]
            ],
        )
        conn.executemany(
            "INSERT INTO artists VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    a["mbid"],
                    a["name"],
                    a["bio"],
                    a["origin_country"],
                    a["formed_year"],
                    a["primary_genre_id"],
                    a["primary_subgenre_id"],
                    a["coord_x"],
                    a["coord_y"],
                    json.dumps(a["genre_vector"]),
                    a["bpm_avg"],
                    a["energy_avg"],
                    a["popularity"],
                )
                for a in seed["artists"]
            ],
        )
        conn.executemany(
            "INSERT INTO tracks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    t["mbid"],
                    t["artist_mbid"],
                    t["artist_name"],
                    t["title"],
                    t["album"],
                    t["year"],
                    t["primary_genre_id"],
                    t["primary_subgenre_id"],
                    json.dumps(t["credits_json"]),
                    t["coord_x"],
                    t["coord_y"],
                    json.dumps(t["genre_vector"]),
                    t["bpm"],
                    t["energy"],
                )
                for t in seed["tracks"]
            ],
        )
        conn.executemany(
            "INSERT INTO artist_edges VALUES (?, ?, ?, ?)",
            [
                (e["source_mbid"], e["target_mbid"], e["weight"], e["shared_listeners"])
                for e in seed["artist_edges"]
            ],
        )
        conn.executemany(
            "INSERT INTO profiles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    p["id"],
                    p["username"],
                    p["display_name"],
                    p["email"],
                    p["location"],
                    p["bio"],
                    p["pronouns"],
                    json.dumps(p["avatar_config"]),
                    json.dumps(p["ui_theme"]),
                    p["pos_x"],
                    p["pos_y"],
                    json.dumps(p["taste_vector"]),
                    json.dumps(p["karma_by_genre"]),
                    json.dumps(p["privacy_settings"]),
                    json.dumps(p["featured_tracks"]),
                    json.dumps(p["watchlist_tracks"]),
                    1 if p.get("is_me") else 0,
                )
                for p in seed["profiles"]
            ],
        )
        now_iso = datetime.now(timezone.utc).isoformat()
        conn.executemany(
            "INSERT INTO reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    r["id"],
                    r["user_id"],
                    r["target_mbid"],
                    r["target_type"],
                    r["rating"],
                    json.dumps(r["proposed_tags"]),
                    r["content"],
                    r.get("production_notes", ""),
                    1 if r["is_verified"] else 0,
                    r["status"],
                    r["vector_distance"],
                    now_iso,
                )
                for r in seed["reviews"]
            ],
        )
        conn.executemany(
            "INSERT INTO follows VALUES (?, ?)",
            [(f["follower_id"], f["following_id"]) for f in seed["follows"]],
        )
        conn.executemany(
            "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    m["id"],
                    m["sender_id"],
                    m["receiver_id"],
                    m["content"],
                    m.get("context_track_mbid"),
                    m.get("context_artist_mbid"),
                    m["created_at"],
                )
                for m in seed["messages"]
            ],
        )


def parse_profile_row(row: sqlite3.Row) -> dict[str, Any]:
    media_dir = DATA_DIR / "profile_media"
    avatar_path = media_dir / f"{row['id']}_avatar.jpg"
    cover_path = media_dir / f"{row['id']}_cover.jpg"

    def media_url(path: Path, kind: str) -> str | None:
        try:
            version = path.stat().st_mtime_ns
        except FileNotFoundError:
            return None
        return f"/media/profile/{row['id']}/{kind}?v={version}"

    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "email": row["email"],
        "location": row["location"],
        "bio": row["bio"],
        "pronouns": row["pronouns"],
        "avatar_config": json.loads(row["avatar_config"]),
        "ui_theme": json.loads(row["ui_theme"]),
        "pos_x": row["pos_x"],
        "pos_y": row["pos_y"],
        "taste_vector": json.loads(row["taste_vector"]),
        "karma_by_genre": json.loads(row["karma_by_genre"]),
        "privacy_settings": json.loads(row["privacy_settings"]),
        "featured_tracks": json.loads(row["featured_tracks"]),
        "watchlist_tracks": json.loads(row["watchlist_tracks"]),
        "avatar_image_url": media_url(avatar_path, "avatar"),
        "cover_image_url": media_url(cover_path, "cover"),
        "is_me": bool(row["is_me"]),
    }


def jpeg_dimensions(image: bytes) -> tuple[int, int] | None:
    if not image.startswith(b"\xff\xd8"):
        return None

    frame_markers = {
        0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
        0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF,
    }
    offset = 2
    while offset + 3 < len(image):
        if image[offset] != 0xFF:
            return None
        while offset < len(image) and image[offset] == 0xFF:
            offset += 1
        if offset >= len(image):
            return None

        marker = image[offset]
        offset += 1
        if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
            continue
        if offset + 2 > len(image):
            return None

        segment_length = int.from_bytes(image[offset : offset + 2], "big")
        if segment_length < 2 or offset + segment_length > len(image):
            return None
        if marker in frame_markers:
            if segment_length < 7:
                return None
            height = int.from_bytes(image[offset + 3 : offset + 5], "big")
            width = int.from_bytes(image[offset + 5 : offset + 7], "big")
            return width, height
        if marker == 0xDA:
            return None
        offset += segment_length
    return None


def recalculate_user_position(conn: sqlite3.Connection, user_id: str) -> tuple[float, float, list[float]]:
    """
    Calcula el centre de masses ponderat de l'usuari en base a:
    - Cançons destacades (featured_tracks, pes 2.0)
    - Reviews positives verificades (rating >= 4, pes proporcional al rating)
    """
    prof_row = conn.execute("SELECT featured_tracks, pos_x, pos_y, taste_vector FROM profiles WHERE id = ?", (user_id,)).fetchone()
    if not prof_row:
        val = round(1.0 / len(GENRE_ORDER), 4)
        return 0.0, 0.0, [val] * len(GENRE_ORDER)

    featured_ids = json.loads(prof_row["featured_tracks"])
    points: list[tuple[float, float, list[float], float]] = []

    if featured_ids:
        placeholders = ",".join("?" for _ in featured_ids)
        for r in conn.execute(
            f"SELECT coord_x, coord_y, genre_vector FROM tracks WHERE mbid IN ({placeholders})",
            featured_ids,
        ).fetchall():
            points.append((r["coord_x"], r["coord_y"], json.loads(r["genre_vector"]), 2.0))

    rev_rows = conn.execute(
        "SELECT target_mbid, target_type, rating FROM reviews WHERE user_id = ? AND is_verified = 1 AND rating >= 3",
        (user_id,),
    ).fetchall()
    for rev in rev_rows:
        tbl = "tracks" if rev["target_type"] == "track" else "artists"
        node = conn.execute(f"SELECT coord_x, coord_y, genre_vector FROM {tbl} WHERE mbid = ?", (rev["target_mbid"],)).fetchone()
        if node:
            weight = 0.8 + (rev["rating"] - 3) * 0.5
            points.append((node["coord_x"], node["coord_y"], json.loads(node["genre_vector"]), weight))

    if not points:
        return prof_row["pos_x"], prof_row["pos_y"], json.loads(prof_row["taste_vector"])

    total_w = sum(p[3] for p in points)
    new_x = round(sum(p[0] * p[3] for p in points) / total_w, 2)
    new_y = round(sum(p[1] * p[3] for p in points) / total_w, 2)
    vec = [0.0] * len(GENRE_ORDER)
    for _, _, gv, w in points:
        for i, v in enumerate(gv):
            vec[i] += v * w
    vsum = sum(vec) or 1.0
    norm_vec = [round(v / vsum, 4) for v in vec]

    conn.execute(
        "UPDATE profiles SET pos_x = ?, pos_y = ?, taste_vector = ? WHERE id = ?",
        (new_x, new_y, json.dumps(norm_vec), user_id),
    )
    return new_x, new_y, norm_vec


def get_bootstrap_payload(conn: sqlite3.Connection, user_id: str) -> dict[str, Any]:
    genres = [dict(r) for r in conn.execute("SELECT * FROM genres").fetchall()]
    artists = []
    for r in conn.execute("SELECT * FROM artists").fetchall():
        d = dict(r)
        d["genre_vector"] = json.loads(d["genre_vector"])
        artists.append(d)

    profile_row = conn.execute(
        "SELECT featured_tracks FROM profiles WHERE id = ?",
        (user_id,),
    ).fetchone()
    featured_track_ids = json.loads(profile_row["featured_tracks"]) if profile_row else []
    track_columns = (
        "mbid, artist_mbid, artist_name, title, album, year, primary_genre_id, "
        "primary_subgenre_id, credits_json, coord_x, coord_y, genre_vector, bpm, energy"
    )
    priority_order = ""
    query_params: list[Any] = []
    if featured_track_ids:
        placeholders = ",".join("?" for _ in featured_track_ids)
        priority_order = f"CASE WHEN mbid IN ({placeholders}) THEN 0 ELSE 1 END, "
        query_params.extend(featured_track_ids)
    query_params.append(MAX_BOOTSTRAP_TRACKS_PER_ARTIST)
    tracks = []
    for r in conn.execute(
        f"""
        SELECT {track_columns}
        FROM (
            SELECT {track_columns},
                   ROW_NUMBER() OVER (
                       PARTITION BY artist_mbid
                       ORDER BY {priority_order}year ASC, album COLLATE NOCASE ASC,
                                title COLLATE NOCASE ASC, mbid ASC
                   ) AS artist_track_rank
            FROM tracks
        )
        WHERE artist_track_rank <= ?
        ORDER BY artist_mbid, artist_track_rank
        """,
        query_params,
    ).fetchall():
        d = dict(r)
        d["credits_json"] = json.loads(d["credits_json"])
        d["genre_vector"] = json.loads(d["genre_vector"])
        tracks.append(d)

    edges = [dict(r) for r in conn.execute("SELECT * FROM artist_edges").fetchall()]

    all_profiles = [parse_profile_row(r) for r in conn.execute("SELECT * FROM profiles").fetchall()]
    me = next((p for p in all_profiles if p["id"] == user_id), None)
    if me is None:
        raise ValueError("El compte autenticat no té un perfil associat.")
    me["is_me"] = True

    # Respectar privacitat independent (show_my_avatar i see_other_avatars)
    see_others = me["privacy_settings"].get("see_other_avatars", True)
    visible_profiles = []
    for p in all_profiles:
        if p["id"] == me["id"]:
            visible_profiles.append(p)
        else:
            p_copy = dict(p)
            p_copy.pop("email", None)
            p_copy["is_me"] = False
            # Només es mostra al mapa si tant l'usuari extern vol ser vist com si jo vull veure altres
            p_copy["visible_on_map"] = bool(see_others and p["privacy_settings"].get("show_my_avatar", True))
            visible_profiles.append(p_copy)

    reviews = []
    prof_map = {p["id"]: p for p in all_profiles}
    for r in conn.execute("SELECT * FROM reviews ORDER BY created_at DESC").fetchall():
        d = dict(r)
        d["proposed_tags"] = json.loads(d["proposed_tags"])
        d["is_verified"] = bool(d["is_verified"])
        author = prof_map.get(d["user_id"])
        d["username"] = author["username"] if author else "anònim"
        d["display_name"] = author["display_name"] if author else "Anònim"
        reviews.append(d)

    follows = [dict(r) for r in conn.execute("SELECT * FROM follows").fetchall()]
    messages = [
        dict(r)
        for r in conn.execute(
            """
            SELECT * FROM messages
            WHERE sender_id = ? OR receiver_id = ?
            ORDER BY created_at ASC
            """,
            (user_id, user_id),
        ).fetchall()
    ]

    return {
        "genre_order": GENRE_ORDER,
        "genres": genres,
        "artists": artists,
        "tracks": tracks,
        "artist_edges": edges,
        "me": me,
        "profiles": visible_profiles,
        "reviews": reviews,
        "follows": follows,
        "messages": messages,
    }


def get_public_profile_payload(conn: sqlite3.Connection, profile_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM profiles WHERE id = ?", (profile_id,)).fetchone()
    if not row:
        return None

    profile = parse_profile_row(row)
    featured_ids = profile["featured_tracks"]
    featured_tracks: list[dict[str, Any]] = []
    if featured_ids:
        placeholders = ",".join("?" for _ in featured_ids)
        track_rows = conn.execute(
            f"""
            SELECT mbid, artist_mbid, artist_name, title, album, year, primary_genre_id,
                   primary_subgenre_id, credits_json, coord_x, coord_y, genre_vector, bpm, energy
            FROM tracks
            WHERE mbid IN ({placeholders})
            """,
            featured_ids,
        ).fetchall()
        track_map = {}
        for track_row in track_rows:
            track = dict(track_row)
            track["credits_json"] = json.loads(track["credits_json"])
            track["genre_vector"] = json.loads(track["genre_vector"])
            track_map[track["mbid"]] = track
        featured_tracks = [track_map[mbid] for mbid in featured_ids if mbid in track_map]

    public_profile = {
        key: profile[key]
        for key in (
            "id",
            "username",
            "display_name",
            "location",
            "bio",
            "pronouns",
            "avatar_config",
            "karma_by_genre",
            "featured_tracks",
            "avatar_image_url",
            "cover_image_url",
        )
    }
    public_profile["is_me"] = False

    return {
        "profile": public_profile,
        "featured_tracks": featured_tracks,
        "following_count": conn.execute(
            "SELECT COUNT(*) FROM follows WHERE follower_id = ?", (profile_id,)
        ).fetchone()[0],
        "follower_count": conn.execute(
            "SELECT COUNT(*) FROM follows WHERE following_id = ?", (profile_id,)
        ).fetchone()[0],
        "review_count": conn.execute(
            "SELECT COUNT(*) FROM reviews WHERE user_id = ? AND is_verified = 1", (profile_id,)
        ).fetchone()[0],
    }


def generate_community_reply(peer: dict[str, Any], user_text: str, mode: str, conn: sqlite3.Connection) -> tuple[str, str | None]:
    """Genera una resposta realista contextualitzada segons l'especialitat del membre comunitari."""
    lower = user_text.lower()
    tracks = [dict(r) for r in conn.execute("SELECT * FROM tracks").fetchall()]
    featured = [t for t in tracks if t["mbid"] in peer.get("featured_tracks", [])]
    suggested = featured[0] if featured else (tracks[0] if tracks else None)

    top_genre = max(peer.get("karma_by_genre", {"experimental_avant": 10}).items(), key=lambda x: x[1])[0]
    genre_row = conn.execute("SELECT name FROM genres WHERE id = ?", (top_genre,)).fetchone()
    genre_name = genre_row["name"] if genre_row else "música"

    if any(w in lower for w in ("producc", "equip", "sintet", "cinta", "bater", "guitar", "studio", "estudi", "com ")):
        if suggested:
            credits = json.loads(suggested["credits_json"])
            return (
                f"Molt bona pregunta tècnica! Dins de {genre_name}, una referència clau per entendre aquesta sonoritat és '{suggested['title']}' ({suggested['artist_name']}), produïda per {credits.get('producer', 'equip original')} a {credits.get('studio', 'estudi clàssic')} ({suggested['bpm']} BPM). Fixa't en l'espai entre freqüències!",
                suggested["mbid"],
            )
    if mode == "contrast":
        if suggested:
            return (
                f"M'encanta connectar amb algú d'una altra regió del mapa! Si t'interessa iniciar-te en {genre_name}, et recomano començar per '{suggested['title']}' de {suggested['artist_name']}. Què m'aconsellaries tu de la teva zona?",
                suggested["mbid"],
            )
    if suggested:
        return (
            f"Comparteixo totalment la sintonia! Si ja et mous per aquesta àrea, escolta '{suggested['title']}' de {suggested['artist_name']} ({suggested['album']}, {suggested['year']}) — crec que encaixa molt amb el teu mapa.",
            suggested["mbid"],
        )
    return (f"Salutacions des de la regió de {genre_name}! Compte amb les transicions entre subgèneres.", None)


class AppHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Log concís sense saturar
        pass

    def _accepts_gzip(self) -> bool:
        for encoding in self.headers.get("Accept-Encoding", "").split(","):
            name, *parameters = encoding.strip().split(";")
            if name.strip().lower() != "gzip":
                continue
            quality = 1.0
            for parameter in parameters:
                key, separator, value = parameter.strip().partition("=")
                if key.lower() == "q" and separator:
                    try:
                        quality = float(value)
                    except ValueError:
                        return False
            return quality > 0
        return False

    def _compress_if_accepted(self, body: bytes) -> tuple[bytes, dict[str, str]]:
        if not self._accepts_gzip():
            return body, {"Vary": "Accept-Encoding"}
        compressed = gzip.compress(body, compresslevel=5)
        if len(compressed) < len(body):
            return compressed, {"Content-Encoding": "gzip", "Vary": "Accept-Encoding"}
        return body, {"Vary": "Accept-Encoding"}

    def _send_json(self, data: Any, status: int = 200, headers: dict[str, str] | None = None) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        body, compression_headers = self._compress_if_accepted(body)
        response_headers = {**(headers or {}), **compression_headers}
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in response_headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw)

    def _session_token(self) -> str | None:
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        morsel = cookie.get(SESSION_COOKIE_NAME)
        return morsel.value if morsel else None

    def _authenticated_user_id(self) -> str | None:
        token = self._session_token()
        if not token:
            return None
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        now_iso = utc_now().isoformat()
        with get_conn() as conn:
            row = conn.execute(
                "SELECT user_id FROM auth_sessions WHERE token_hash = ? AND expires_at > ?",
                (token_hash, now_iso),
            ).fetchone()
        return row["user_id"] if row else None

    def _new_session(self, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        now = utc_now()
        with get_conn() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?", (now.isoformat(),))
            conn.execute(
                "INSERT INTO auth_sessions VALUES (?, ?, ?, ?)",
                (
                    hashlib.sha256(token.encode("utf-8")).hexdigest(),
                    user_id,
                    (now + SESSION_LIFETIME).isoformat(),
                    now.isoformat(),
                ),
            )
        return token

    def _session_cookie(self, token: str, max_age: int) -> str:
        return (
            f"{SESSION_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Strict; "
            f"Max-Age={max_age}"
        )

    def _handle_auth_session(self) -> None:
        token = self._session_token()
        if not token:
            self._send_json({"authenticated": False})
            return
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        with get_conn() as conn:
            row = conn.execute(
                """
                SELECT u.id, p.username, p.display_name, u.onboarding_complete
                FROM auth_sessions s
                JOIN auth_users u ON u.id = s.user_id
                JOIN profiles p ON p.id = u.id
                WHERE s.token_hash = ? AND s.expires_at > ?
                """,
                (token_hash, utc_now().isoformat()),
            ).fetchone()
        if not row:
            self._send_json({"authenticated": False})
            return
        self._send_json({
            "authenticated": True,
            "user": {
                "id": row["id"],
                "username": row["username"],
                "display_name": row["display_name"],
            },
            "needs_onboarding": not bool(row["onboarding_complete"]),
        })

    def _handle_auth_register(self, body: dict[str, Any]) -> None:
        username = body.get("username")
        password = body.get("password")
        if not isinstance(username, str) or not USERNAME_PATTERN.fullmatch(username.strip()):
            self._send_json(
                {"error": "El nom d'usuari ha de tenir entre 3 i 24 caràcters (lletres, números o _)."},
                status=400,
            )
            return
        username = username.strip()
        if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
            self._send_json({"error": "La contrasenya ha de tenir entre 8 i 128 caràcters."}, status=400)
            return

        user_id = str(uuid.uuid4())
        password_hash = hash_password(password)
        try:
            with get_conn() as conn:
                exists = conn.execute(
                    "SELECT 1 FROM profiles WHERE username = ? COLLATE NOCASE",
                    (username,),
                ).fetchone()
                if exists:
                    self._send_json({"error": "Aquest nom d'usuari ja està en ús."}, status=409)
                    return

                template = conn.execute("SELECT * FROM profiles WHERE id = ?", (SEED_PROFILE_ID,)).fetchone()
                if not template:
                    self._send_json({"error": "No s'ha trobat el perfil base per crear el compte."}, status=500)
                    return

                avatar_config = json.loads(template["avatar_config"])
                avatar_config["badge"] = "Nouvingut"
                now_iso = utc_now().isoformat()
                conn.execute(
                    """
                    INSERT INTO profiles (
                        id, username, display_name, email, location, bio, pronouns,
                        avatar_config, ui_theme, pos_x, pos_y, taste_vector,
                        karma_by_genre, privacy_settings, featured_tracks, watchlist_tracks, is_me
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                    """,
                    (
                        user_id,
                        username,
                        username,
                        "",
                        "",
                        "",
                        "",
                        json.dumps(avatar_config),
                        template["ui_theme"],
                        template["pos_x"],
                        template["pos_y"],
                        template["taste_vector"],
                        json.dumps({}),
                        template["privacy_settings"],
                        json.dumps([]),
                        json.dumps([]),
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO auth_users (id, username, password_hash, created_at, onboarding_complete)
                    VALUES (?, ?, ?, ?, 0)
                    """,
                    (user_id, username, password_hash, now_iso),
                )
        except sqlite3.IntegrityError:
            self._send_json({"error": "Aquest nom d'usuari ja està en ús."}, status=409)
            return

        token = self._new_session(user_id)
        self._send_json(
            {
                "authenticated": True,
                "needs_onboarding": True,
                "user": {"id": user_id, "username": username, "display_name": username},
            },
            headers={"Set-Cookie": self._session_cookie(token, int(SESSION_LIFETIME.total_seconds()))},
        )

    def _handle_auth_login(self, body: dict[str, Any]) -> None:
        username = body.get("username")
        password = body.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or not 1 <= len(password) <= 128:
            self._send_json({"error": "Nom d'usuari o contrasenya incorrectes."}, status=401)
            return
        with get_conn() as conn:
            row = conn.execute(
                """
                SELECT id, username, password_hash, onboarding_complete
                FROM auth_users WHERE username = ? COLLATE NOCASE
                """,
                (username.strip(),),
            ).fetchone()
        if not row or not verify_password(password, row["password_hash"]):
            self._send_json({"error": "Nom d'usuari o contrasenya incorrectes."}, status=401)
            return

        token = self._new_session(row["id"])
        self._send_json(
            {
                "authenticated": True,
                "needs_onboarding": not bool(row["onboarding_complete"]),
                "user": {"id": row["id"], "username": row["username"]},
            },
            headers={"Set-Cookie": self._session_cookie(token, int(SESSION_LIFETIME.total_seconds()))},
        )

    def _handle_auth_logout(self) -> None:
        token = self._session_token()
        if token:
            token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
            with get_conn() as conn:
                conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", (token_hash,))
        self._send_json(
            {"ok": True},
            headers={"Set-Cookie": self._session_cookie("", 0)},
        )

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path.startswith("/media/profile/"):
            if not self._authenticated_user_id():
                self._send_json({"error": "Cal iniciar sessió."}, status=401)
                return
            self._handle_profile_media(path)
            return

        if path == "/api/auth/session":
            self._handle_auth_session()
            return

        user_id = None
        if path.startswith("/api/"):
            user_id = self._authenticated_user_id()
            if not user_id:
                self._send_json({"error": "Cal iniciar sessió."}, status=401)
                return

        if path == "/api/catalog/image":
            query = parse_qs(parsed.query)
            kind = query.get("kind", [""])[0]
            mbid = query.get("mbid", [""])[0]
            if kind not in {"artist", "track"} or not is_valid_mbid(mbid):
                self._send_json({"error": "La petició d'imatge no és vàlida."}, status=400)
                return
            try:
                self._send_json({"url": get_catalog_image_url(kind, mbid)})
            except CatalogImageError as error:
                self.log_error("catalog image lookup failed: %s", error)
                self._send_json({"error": str(error)}, status=503)
            return

        if path == "/api/catalog/search":
            query = parse_qs(parsed.query).get("q", [""])[0]
            try:
                results = search_artists(query)
                with get_conn() as conn:
                    linked_ids = {
                        row["musicbrainz_mbid"]
                        for row in conn.execute(
                            "SELECT musicbrainz_mbid FROM musicbrainz_artist_links"
                        ).fetchall()
                    }
                    local_names = {
                        row["name"].casefold()
                        for row in conn.execute("SELECT name FROM artists").fetchall()
                    }
                for result in results:
                    result["already_imported"] = result["id"] in linked_ids
                    result["local_name_match"] = result["name"].casefold() in local_names
                self._send_json({"artists": results})
            except MusicBrainzInputError as error:
                self._send_json({"error": str(error)}, status=400)
            except MusicBrainzError as error:
                self._send_json({"error": str(error)}, status=503)
            return

        if path == "/api/catalog/sync-status":
            self._send_json(get_catalog_sync_status())
            return

        if path == "/api/bootstrap":
            with get_conn() as conn:
                self._send_json(get_bootstrap_payload(conn, user_id))
            return

        if path.startswith("/api/profiles/"):
            profile_id = unquote(path[len("/api/profiles/"):])
            with get_conn() as conn:
                profile_payload = get_public_profile_payload(conn, profile_id)
            if profile_payload is None:
                self._send_json({"error": "No s'ha trobat aquest perfil."}, status=404)
                return
            self._send_json(profile_payload)
            return

        if path == "/api/chat/matches":
            qs = parse_qs(parsed.query)
            mode = qs.get("mode", ["affinity"])[0]
            with get_conn() as conn:
                profiles = [parse_profile_row(r) for r in conn.execute("SELECT * FROM profiles").fetchall()]
                registered_ids = {
                    row["id"] for row in conn.execute("SELECT id FROM auth_users").fetchall()
                }
                me = next(p for p in profiles if p["id"] == user_id)
                others = [p for p in profiles if p["id"] != me["id"]]
                scored = []
                for p in others:
                    sim = cosine_similarity(me["taste_vector"], p["taste_vector"])
                    dist = math.hypot(me["pos_x"] - p["pos_x"], me["pos_y"] - p["pos_y"])
                    public_profile = dict(p)
                    public_profile.pop("email", None)
                    public_profile["is_me"] = False
                    public_profile["is_registered"] = p["id"] in registered_ids
                    scored.append({
                        **public_profile,
                        "affinity_score": round(sim * 100, 1),
                        "map_distance": round(dist, 1),
                    })
                if mode == "contrast":
                    scored.sort(key=lambda x: (-x["map_distance"], x["affinity_score"]))
                else:
                    scored.sort(key=lambda x: (-x["affinity_score"], x["map_distance"]))
                self._send_json({"mode": mode, "matches": scored})
            return

        if path == "/api/messages":
            qs = parse_qs(parsed.query)
            peer_id = qs.get("peer_id", [None])[0]
            peer_profiles = []
            with get_conn() as conn:
                if peer_id:
                    rows = conn.execute(
                        """
                        SELECT * FROM messages
                        WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
                        ORDER BY created_at ASC
                        """,
                        (user_id, peer_id, peer_id, user_id),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT * FROM messages
                        WHERE sender_id = ? OR receiver_id = ?
                        ORDER BY created_at ASC
                        """,
                        (user_id, user_id),
                    ).fetchall()
                    peer_ids = {
                        message["sender_id"] if message["sender_id"] != user_id else message["receiver_id"]
                        for message in rows
                    } - {user_id}
                    if peer_ids:
                        placeholders = ",".join("?" for _ in peer_ids)
                        profiles = conn.execute(
                            f"SELECT * FROM profiles WHERE id IN ({placeholders})",
                            tuple(peer_ids),
                        ).fetchall()
                        me_row = conn.execute(
                            "SELECT privacy_settings FROM profiles WHERE id = ?",
                            (user_id,),
                        ).fetchone()
                        see_others = json.loads(me_row["privacy_settings"]).get("see_other_avatars", True)
                        for profile_row in profiles:
                            profile = parse_profile_row(profile_row)
                            profile.pop("email", None)
                            profile["is_me"] = False
                            profile["visible_on_map"] = bool(
                                see_others and profile["privacy_settings"].get("show_my_avatar", True)
                            )
                            peer_profiles.append(profile)
                self._send_json({
                    "messages": [dict(r) for r in rows],
                    "profiles": peer_profiles,
                })
            return

        if path == "/api/forum/posts":
            with get_conn() as conn:
                rows = conn.execute(
                    """
                    SELECT p.*, pr.username,
                        (SELECT COUNT(*) FROM forum_comments c WHERE c.post_id = p.id) AS comment_count,
                        (SELECT COUNT(*) FROM forum_votes v WHERE v.post_id = p.id) AS score,
                        EXISTS(SELECT 1 FROM forum_votes v WHERE v.post_id = p.id AND v.user_id = ?) AS voted
                    FROM forum_posts p
                    JOIN profiles pr ON pr.id = p.author_id
                    ORDER BY p.created_at DESC
                    """,
                    (user_id,),
                ).fetchall()
                self._send_json({"posts": [dict(row) for row in rows]})
            return

        if path == "/api/forum/comments":
            post_id = parse_qs(parsed.query).get("post_id", [""])[0]
            with get_conn() as conn:
                rows = conn.execute(
                    """
                    SELECT c.*, pr.username FROM forum_comments c
                    JOIN profiles pr ON pr.id = c.author_id
                    WHERE c.post_id = ? ORDER BY c.created_at ASC
                    """,
                    (post_id,),
                ).fetchall()
                self._send_json({"comments": [dict(row) for row in rows]})
            return

        # Servir fitxers estàtics des de public/
        rel_path = "index.html" if path in ("/", "") else path.lstrip("/")
        target = (PUBLIC_DIR / rel_path).resolve()
        if not str(target).startswith(str(PUBLIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        mime, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        mime_type = mime or "application/octet-stream"
        compressible = (
            mime_type.startswith("text/")
            or mime_type in ("application/javascript", "application/json", "image/svg+xml")
        )
        response_headers = {"Cache-Control": "no-cache"}
        if compressible:
            content, compression_headers = self._compress_if_accepted(content)
            response_headers.update(compression_headers)
        etag = f'"{hashlib.sha256(content).hexdigest()}"'
        requested_etags = {
            value.strip() for value in self.headers.get("If-None-Match", "").split(",")
        }
        if etag in requested_etags or "*" in requested_etags:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            for name, value in response_headers.items():
                self.send_header(name, value)
            self.end_headers()
            return

        self.send_response(HTTPStatus.OK)
        self.send_header(
            "Content-Type",
            f"{mime_type}; charset=utf-8"
            if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json")
            else mime_type,
        )
        self.send_header("Content-Length", str(len(content)))
        self.send_header("ETag", etag)
        for name, value in response_headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/auth/logout":
            self._handle_auth_logout()
            return
        if path in ("/api/auth/login", "/api/auth/register"):
            body = self._read_json()
            if path == "/api/auth/login":
                self._handle_auth_login(body)
            else:
                self._handle_auth_register(body)
            return

        user_id = self._authenticated_user_id()
        if not user_id:
            self._send_json({"error": "Cal iniciar sessió."}, status=401)
            return

        if path == "/api/profile/image":
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json({"error": "La mida de la imatge no és vàlida."}, status=400)
                return
            if content_length > MAX_PROFILE_IMAGE_REQUEST_BYTES:
                self.close_connection = True
                self._send_json(
                    {"error": "La imatge supera la mida màxima permesa."},
                    status=413,
                    headers={"Connection": "close"},
                )
                return
            try:
                body = self._read_json()
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json({"error": "Les dades de la imatge no són JSON vàlid."}, status=400)
                return
            if not isinstance(body, dict):
                self._send_json({"error": "Les dades de la imatge no són vàlides."}, status=400)
                return
            self._handle_profile_image(body, user_id)
            return

        body = self._read_json()

        if path == "/api/catalog/sync-existing":
            try:
                self._send_json(start_existing_catalog_sync(), status=202)
            except MusicBrainzError as error:
                self._send_json({"error": str(error)}, status=503)
            return
        if path == "/api/catalog/import":
            artist_mbid = body.get("artist_mbid")
            genre_id = body.get("genre_id")
            if not isinstance(artist_mbid, str) or not is_valid_mbid(artist_mbid):
                self._send_json({"error": "L'identificador de MusicBrainz no és vàlid."}, status=400)
                return
            if genre_id is not None and not isinstance(genre_id, str):
                self._send_json({"error": "El gènere principal no és vàlid."}, status=400)
                return
            try:
                validate_musicbrainz_config()
            except MusicBrainzError as error:
                self._send_json({"error": str(error)}, status=503)
                return
            try:
                imported = import_musicbrainz_artist(artist_mbid, genre_id)
                with get_conn() as conn:
                    bootstrap = get_bootstrap_payload(conn, user_id)
                self._send_json({"ok": True, "catalog": imported, "bootstrap": bootstrap})
            except MusicBrainzInputError as error:
                self._send_json({"error": str(error)}, status=400)
            except MusicBrainzError as error:
                self._send_json({"error": str(error)}, status=502)
            except sqlite3.IntegrityError:
                self._send_json(
                    {"error": "L'artista ja està vinculat a una altra entrada del catàleg."},
                    status=409,
                )
            return

        if path == "/api/onboarding/complete":
            self._handle_complete_onboarding(body, user_id)
            return
        if path == "/api/reviews":
            self._handle_post_review(body, user_id)
            return
        if path == "/api/profile/update":
            self._handle_profile_update(body, user_id)
            return
        if path == "/api/profile/toggle-featured":
            self._handle_toggle_track_list(body, user_id, "featured_tracks", recalc=True)
            return
        if path == "/api/profile/toggle-watchlist":
            self._handle_toggle_track_list(body, user_id, "watchlist_tracks", recalc=False)
            return
        if path == "/api/follows/toggle":
            self._handle_toggle_follow(body, user_id)
            return
        if path == "/api/messages":
            self._handle_post_message(body, user_id)
            return
        if path == "/api/messages/edit":
            self._handle_edit_message(body, user_id)
            return
        if path == "/api/messages/delete":
            self._handle_delete_message(body, user_id)
            return
        if path == "/api/forum/posts":
            self._handle_create_forum_post(body, user_id)
            return
        if path == "/api/forum/posts/edit":
            self._handle_edit_forum_post(body, user_id)
            return
        if path == "/api/forum/posts/delete":
            self._handle_delete_forum_post(body, user_id)
            return
        if path == "/api/forum/comments":
            self._handle_create_forum_comment(body, user_id)
            return
        if path == "/api/forum/comments/edit":
            self._handle_edit_forum_comment(body, user_id)
            return
        if path == "/api/forum/comments/delete":
            self._handle_delete_forum_comment(body, user_id)
            return
        if path == "/api/forum/vote":
            self._handle_forum_vote(body, user_id)
            return

        self._send_json({"error": "Endpoint no trobat"}, status=404)

    def _handle_complete_onboarding(self, body: dict[str, Any], user_id: str) -> None:
        track_ids = body.get("track_mbids")
        if (
            not isinstance(track_ids, list)
            or not 3 <= len(track_ids) <= 4
            or any(not isinstance(track_id, str) or not track_id for track_id in track_ids)
            or len(set(track_ids)) != len(track_ids)
        ):
            self._send_json({"error": "Tria 3 o 4 cançons diferents per continuar."}, status=400)
            return

        with get_conn() as conn:
            placeholders = ",".join("?" for _ in track_ids)
            found = conn.execute(
                f"SELECT COUNT(*) FROM tracks WHERE mbid IN ({placeholders})",
                track_ids,
            ).fetchone()[0]
            if found != len(track_ids):
                self._send_json({"error": "Una de les cançons escollides no existeix."}, status=400)
                return

            conn.execute(
                "UPDATE profiles SET featured_tracks = ? WHERE id = ?",
                (json.dumps(track_ids), user_id),
            )
            recalculate_user_position(conn, user_id)
            conn.execute(
                "UPDATE auth_users SET onboarding_complete = 1 WHERE id = ?",
                (user_id,),
            )
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "bootstrap": payload})

    def _handle_post_review(self, body: dict[str, Any], user_id: str) -> None:
        target_mbid = body.get("target_mbid", "")
        target_type = body.get("target_type", "track")
        rating = max(1, min(5, int(body.get("rating", 5))))
        proposed_tags = [t for t in body.get("proposed_tags", []) if t in GENRE_ORDER]
        content = (body.get("content") or "").strip()
        production_notes = (body.get("production_notes") or "").strip()

        if not target_mbid or not content:
            self._send_json({"error": "Cal especificar el node i el text de la review."}, status=400)
            return

        with get_conn() as conn:
            tbl = "tracks" if target_type == "track" else "artists"
            target_row = conn.execute(f"SELECT * FROM {tbl} WHERE mbid = ?", (target_mbid,)).fetchone()
            if not target_row:
                self._send_json({"error": "Node no trobat."}, status=404)
                return

            base_vec = json.loads(target_row["genre_vector"])
            artist_name = target_row["artist_name"] if target_type == "track" else target_row["name"]

            # Construir vector de les etiquetes proposades
            if proposed_tags:
                prop_vec = [1.0 if g in proposed_tags else 0.0 for g in GENRE_ORDER]
                psum = sum(prop_vec) or 1.0
                prop_vec = [v / psum for v in prop_vec]
                sim = cosine_similarity(base_vec, prop_vec)
                vec_dist = round(1.0 - sim, 3)
            else:
                sim = 1.0
                vec_dist = 0.0

            # Filtre Anti-Trolls: divergència vectorial respecte al perfil base
            is_verified = (not proposed_tags) or (sim >= ANTI_TROLL_COSINE_THRESHOLD)
            status = "verified" if is_verified else "quarantined"

            rev_id = str(uuid.uuid4())
            now_iso = datetime.now(timezone.utc).isoformat()
            conn.execute(
                "INSERT INTO reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    rev_id,
                    user_id,
                    target_mbid,
                    target_type,
                    rating,
                    json.dumps(proposed_tags),
                    content,
                    production_notes,
                    1 if is_verified else 0,
                    status,
                    vec_dist,
                    now_iso,
                ),
            )

            karma_delta = 0
            node_shifted = False

            if is_verified and proposed_tags:
                prof_row = conn.execute("SELECT karma_by_genre FROM profiles WHERE id = ?", (user_id,)).fetchone()
                karma = json.loads(prof_row["karma_by_genre"])
                # Pes segons reputació en el territori del node
                primary_g = target_row["primary_genre_id"]
                territory_karma = karma.get(primary_g, 10)
                influence = min(0.18, 0.06 + territory_karma * 0.0008)

                for tag in proposed_tags:
                    karma[tag] = karma.get(tag, 0) + 5
                    karma_delta += 5
                conn.execute("UPDATE profiles SET karma_by_genre = ? WHERE id = ?", (json.dumps(karma), user_id))

                # Recalcular vector i coordenades (X, Y) del node (auto-modificació del mapa!)
                prop_vec = [1.0 if g in proposed_tags else 0.0 for g in GENRE_ORDER]
                psum = sum(prop_vec) or 1.0
                prop_vec = [v / psum for v in prop_vec]

                new_vec = [
                    round(base_vec[i] * (1.0 - influence) + prop_vec[i] * influence, 4)
                    for i in range(len(GENRE_ORDER))
                ]
                vsum = sum(new_vec) or 1.0
                new_vec = [round(v / vsum, 4) for v in new_vec]
                new_x, new_y = project_vector_to_2d(
                    new_vec,
                    target_row["primary_subgenre_id"],
                    f"shift:{target_mbid}",
                    jitter_amp=14.0,
                )
                # Blend suau des de la posició anterior cap a la nova projecció
                blended_x = round(target_row["coord_x"] * 0.65 + new_x * 0.35, 2)
                blended_y = round(target_row["coord_y"] * 0.65 + new_y * 0.35, 2)
                conn.execute(
                    f"UPDATE {tbl} SET genre_vector = ?, coord_x = ?, coord_y = ? WHERE mbid = ?",
                    (json.dumps(new_vec), blended_x, blended_y, target_mbid),
                )
                node_shifted = True

            # Recalcular ubicació de l'avatar de l'usuari
            new_px, new_py, _ = recalculate_user_position(conn, user_id)
            payload = get_bootstrap_payload(conn, user_id)

        if not is_verified:
            msg = (
                f"Review desada, però les etiquetes proposades ({', '.join(proposed_tags)}) han entrat en QUARANTENA "
                f"(divergència vectorial {vec_dist:.2f} respecte al perfil base de {artist_name}). "
                f"El mapa manté el rigor històric fins a consens comunitari."
            )
        elif node_shifted:
            msg = (
                f"Review verificada! Has guanyat +{karma_delta} de Karma territorial. "
                f"El node s'ha reajustat lleugerament i el teu avatar ara és a ({new_px}, {new_py})."
            )
        else:
            msg = f"Review verificada! La posició del teu avatar s'ha actualitzat a ({new_px}, {new_py})."

        self._send_json({
            "status": status,
            "is_verified": is_verified,
            "vector_distance": vec_dist,
            "message": msg,
            "bootstrap": payload,
        })

    def _handle_profile_media(self, path: str) -> None:
        parts = path.strip("/").split("/")
        if (
            len(parts) != 4
            or parts[:2] != ["media", "profile"]
            or parts[3] not in ("avatar", "cover")
            or not re.fullmatch(r"[0-9a-f-]{36}", parts[2])
        ):
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        user_id, kind = parts[2], parts[3]
        with get_conn() as conn:
            exists = conn.execute("SELECT 1 FROM profiles WHERE id = ?", (user_id,)).fetchone()
        media_path = DATA_DIR / "profile_media" / f"{user_id}_{kind}.jpg"
        if not exists or not media_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        try:
            content = media_path.read_bytes()
        except OSError:
            self._send_json({"error": "No s'ha pogut llegir la imatge del perfil."}, status=500)
            return
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "private, no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(content)

    def _handle_profile_image(self, body: dict[str, Any], user_id: str) -> None:
        kind = body.get("kind")
        if kind not in ("avatar", "cover"):
            self._send_json({"error": "Tria una foto de perfil o una imatge de portada."}, status=400)
            return

        media_dir = DATA_DIR / "profile_media"
        media_path = media_dir / f"{user_id}_{kind}.jpg"
        if body.get("remove") is True:
            try:
                if media_path.exists():
                    media_path.unlink()
            except OSError:
                self._send_json({"error": "No s'ha pogut eliminar la imatge."}, status=500)
                return
        else:
            image_data = body.get("image_data")
            if not isinstance(image_data, str):
                self._send_json({"error": "Selecciona una imatge abans de desar-la."}, status=400)
                return
            header, separator, encoded = image_data.partition(",")
            if not separator or header != "data:image/jpeg;base64":
                self._send_json({"error": "La imatge ha d'estar en format JPEG."}, status=400)
                return
            try:
                image = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error):
                self._send_json({"error": "Les dades de la imatge no són vàlides."}, status=400)
                return
            if not image or len(image) > MAX_PROFILE_IMAGE_BYTES:
                self._send_json({"error": "La imatge no pot superar els 4 MB."}, status=413)
                return

            dimensions = jpeg_dimensions(image)
            if (
                dimensions is None
                or dimensions[0] < 1
                or dimensions[1] < 1
                or dimensions[0] > 4096
                or dimensions[1] > 4096
                or dimensions[0] * dimensions[1] > 16_000_000
            ):
                self._send_json({"error": "La imatge JPEG no és vàlida o té una resolució massa gran."}, status=400)
                return

            temporary_path = media_dir / f".{user_id}_{kind}_{uuid.uuid4().hex}.tmp"
            try:
                media_dir.mkdir(parents=True, exist_ok=True)
                temporary_path.write_bytes(image)
                temporary_path.replace(media_path)
            except OSError:
                if temporary_path.exists():
                    try:
                        temporary_path.unlink()
                    except FileNotFoundError:
                        pass
                self._send_json({"error": "No s'ha pogut desar la imatge al servidor."}, status=500)
                return

        with get_conn() as conn:
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "bootstrap": payload})

    def _handle_profile_update(self, body: dict[str, Any], user_id: str) -> None:
        with get_conn() as conn:
            row = conn.execute("SELECT * FROM profiles WHERE id = ?", (user_id,)).fetchone()
            prof = parse_profile_row(row)

            username = (body.get("username") or prof["username"]).strip()
            if not USERNAME_PATTERN.fullmatch(username):
                self._send_json(
                    {"error": "El nom d'usuari ha de tenir entre 3 i 24 caràcters (lletres, números o _)."},
                    status=400,
                )
                return
            duplicate = conn.execute(
                "SELECT 1 FROM profiles WHERE username = ? COLLATE NOCASE AND id != ?",
                (username, user_id),
            ).fetchone()
            if duplicate:
                self._send_json({"error": "Aquest nom d'usuari ja està en ús."}, status=409)
                return
            display_name = (body.get("display_name") or prof["display_name"]).strip()
            email = (body.get("email") or prof["email"]).strip()
            location = (body.get("location") or prof["location"]).strip()
            bio = (body.get("bio") if body.get("bio") is not None else prof["bio"]).strip()
            pronouns = (body.get("pronouns") if body.get("pronouns") is not None else prof["pronouns"]).strip()
            avatar_config = body.get("avatar_config") or prof["avatar_config"]
            ui_theme = body.get("ui_theme") or prof["ui_theme"]
            privacy_settings = body.get("privacy_settings") or prof["privacy_settings"]

            conn.execute(
                """
                UPDATE profiles
                SET username = ?, display_name = ?, email = ?, location = ?, bio = ?, pronouns = ?,
                    avatar_config = ?, ui_theme = ?, privacy_settings = ?
                WHERE id = ?
                """,
                (
                    username,
                    display_name,
                    email,
                    location,
                    bio,
                    pronouns,
                    json.dumps(avatar_config),
                    json.dumps(ui_theme),
                    json.dumps(privacy_settings),
                    user_id,
                ),
            )
            conn.execute("UPDATE auth_users SET username = ? WHERE id = ?", (username, user_id))
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "bootstrap": payload})

    def _handle_toggle_track_list(self, body: dict[str, Any], user_id: str, column: str, recalc: bool) -> None:
        mbid = body.get("track_mbid")
        if not mbid:
            self._send_json({"error": "Falta track_mbid"}, status=400)
            return
        with get_conn() as conn:
            row = conn.execute(f"SELECT {column} FROM profiles WHERE id = ?", (user_id,)).fetchone()
            items: list[str] = json.loads(row[column])
            if mbid in items:
                items.remove(mbid)
                added = False
            else:
                if column == "featured_tracks" and len(items) >= 9:
                    items.pop(0)  # Màxim 9 vinils al grid 3x3 del wireframe
                items.append(mbid)
                added = True
            conn.execute(f"UPDATE profiles SET {column} = ? WHERE id = ?", (json.dumps(items), user_id))
            if recalc:
                recalculate_user_position(conn, user_id)
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "added": added, "bootstrap": payload})

    def _handle_toggle_follow(self, body: dict[str, Any], user_id: str) -> None:
        target_id = body.get("target_user_id")
        if not target_id or target_id == user_id:
            self._send_json({"error": "Usuari invàlid"}, status=400)
            return
        with get_conn() as conn:
            if not conn.execute("SELECT 1 FROM profiles WHERE id = ?", (target_id,)).fetchone():
                self._send_json({"error": "Usuari no trobat."}, status=404)
                return
            exists = conn.execute(
                "SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?",
                (user_id, target_id),
            ).fetchone()
            if exists:
                conn.execute("DELETE FROM follows WHERE follower_id = ? AND following_id = ?", (user_id, target_id))
                following = False
            else:
                conn.execute("INSERT INTO follows VALUES (?, ?)", (user_id, target_id))
                following = True
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "following": following, "bootstrap": payload})

    def _handle_post_message(self, body: dict[str, Any], user_id: str) -> None:
        receiver_id = body.get("receiver_id")
        content_value = body.get("content")
        content = content_value.strip() if isinstance(content_value, str) else ""
        context_track_mbid = body.get("context_track_mbid") or None
        context_artist_mbid = body.get("context_artist_mbid") or None
        mode = body.get("mode", "affinity")

        if not isinstance(receiver_id, str) or not receiver_id or not content or len(content) > 4000:
            self._send_json({"error": "Cal un destinatari i un missatge de fins a 4.000 caràcters."}, status=400)
            return

        with get_conn() as conn:
            peer_row = conn.execute("SELECT * FROM profiles WHERE id = ?", (receiver_id,)).fetchone()
            if not peer_row or receiver_id == user_id:
                self._send_json({"error": "Destinatari invàlid."}, status=404)
                return
            now_iso = datetime.now(timezone.utc).isoformat()
            conn.execute(
                "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)",
                (str(uuid.uuid4()), user_id, receiver_id, content, context_track_mbid, context_artist_mbid, now_iso),
            )
            is_registered = conn.execute(
                "SELECT 1 FROM auth_users WHERE id = ?", (receiver_id,)
            ).fetchone()
            if not is_registered:
                peer = parse_profile_row(peer_row)
                reply_text, reply_track = generate_community_reply(peer, content, mode, conn)
                reply_iso = datetime.now(timezone.utc).isoformat()
                conn.execute(
                    "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (str(uuid.uuid4()), receiver_id, user_id, reply_text, reply_track, None, reply_iso),
                )
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "bootstrap": payload})

    def _handle_edit_message(self, body: dict[str, Any], user_id: str) -> None:
        message_id = body.get("message_id")
        content_value = body.get("content")
        content = content_value.strip() if isinstance(content_value, str) else ""
        if not isinstance(message_id, str) or not message_id or not content or len(content) > 4000:
            self._send_json({"error": "El missatge no pot estar buit ni superar els 4.000 caràcters."}, status=400)
            return

        with get_conn() as conn:
            message = conn.execute(
                "SELECT sender_id FROM messages WHERE id = ?", (message_id,)
            ).fetchone()
            if not message or message["sender_id"] != user_id:
                self._send_json({"error": "No pots editar aquest missatge."}, status=404)
                return
            conn.execute("UPDATE messages SET content = ? WHERE id = ?", (content, message_id))
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "bootstrap": payload})

    def _handle_delete_message(self, body: dict[str, Any], user_id: str) -> None:
        message_id = body.get("message_id")
        if not isinstance(message_id, str) or not message_id:
            self._send_json({"error": "Cal indicar el missatge que vols eliminar."}, status=400)
            return

        with get_conn() as conn:
            message = conn.execute(
                "SELECT sender_id FROM messages WHERE id = ?", (message_id,)
            ).fetchone()
            if not message or message["sender_id"] != user_id:
                self._send_json({"error": "No pots eliminar aquest missatge."}, status=404)
                return
            conn.execute("DELETE FROM messages WHERE id = ?", (message_id,))
            payload = get_bootstrap_payload(conn, user_id)
        self._send_json({"ok": True, "bootstrap": payload})

    def _handle_create_forum_post(self, body: dict[str, Any], user_id: str) -> None:
        category = (body.get("category") or "").strip()
        title = (body.get("title") or "").strip()
        content = (body.get("content") or "").strip()
        categories = {"Cançons", "Artistes", "Àlbums", "Història", "Gèneres", "Descobriments"}
        if category not in categories or not title or len(title) > 160 or not content or len(content) > 5000:
            self._send_json({"error": "Revisa la categoria, el títol (màxim 160 caràcters) i el text (màxim 5.000)."}, status=400)
            return

        with get_conn() as conn:
            conn.execute(
                "INSERT INTO forum_posts VALUES (?, ?, ?, ?, ?, ?)",
                (str(uuid.uuid4()), user_id, category, title, content, datetime.now(timezone.utc).isoformat()),
            )
        self._send_json({"ok": True})

    def _handle_edit_forum_post(self, body: dict[str, Any], user_id: str) -> None:
        post_id = body.get("post_id")
        category = body.get("category")
        title = body.get("title")
        content = body.get("content")
        categories = {"Cançons", "Artistes", "Àlbums", "Història", "Gèneres", "Descobriments"}
        if (
            not isinstance(post_id, str)
            or not post_id
            or not isinstance(category, str)
            or category not in categories
            or not isinstance(title, str)
            or not title.strip()
            or len(title.strip()) > 160
            or not isinstance(content, str)
            or not content.strip()
            or len(content.strip()) > 5000
        ):
            self._send_json({"error": "Revisa la categoria, el títol (màxim 160 caràcters) i el text (màxim 5.000)."}, status=400)
            return

        with get_conn() as conn:
            post = conn.execute(
                "SELECT author_id FROM forum_posts WHERE id = ?", (post_id,)
            ).fetchone()
            if not post or post["author_id"] != user_id:
                self._send_json({"error": "No pots editar aquesta conversa."}, status=404)
                return
            conn.execute(
                "UPDATE forum_posts SET category = ?, title = ?, content = ? WHERE id = ?",
                (category, title.strip(), content.strip(), post_id),
            )
        self._send_json({"ok": True})

    def _handle_delete_forum_post(self, body: dict[str, Any], user_id: str) -> None:
        post_id = body.get("post_id")
        if not isinstance(post_id, str) or not post_id:
            self._send_json({"error": "Cal indicar la conversa que vols eliminar."}, status=400)
            return

        with get_conn() as conn:
            post = conn.execute(
                "SELECT author_id FROM forum_posts WHERE id = ?", (post_id,)
            ).fetchone()
            if not post or post["author_id"] != user_id:
                self._send_json({"error": "No pots eliminar aquesta conversa."}, status=404)
                return
            conn.execute("DELETE FROM forum_comments WHERE post_id = ?", (post_id,))
            conn.execute("DELETE FROM forum_votes WHERE post_id = ?", (post_id,))
            conn.execute("DELETE FROM forum_posts WHERE id = ?", (post_id,))
        self._send_json({"ok": True})

    def _handle_create_forum_comment(self, body: dict[str, Any], user_id: str) -> None:
        post_id = (body.get("post_id") or "").strip()
        content = (body.get("content") or "").strip()
        if not post_id or not content or len(content) > 3000:
            self._send_json({"error": "El comentari no pot estar buit ni superar els 3.000 caràcters."}, status=400)
            return

        with get_conn() as conn:
            if not conn.execute("SELECT 1 FROM forum_posts WHERE id = ?", (post_id,)).fetchone():
                self._send_json({"error": "La conversa no existeix."}, status=404)
                return
            conn.execute(
                "INSERT INTO forum_comments VALUES (?, ?, ?, ?, ?)",
                (str(uuid.uuid4()), post_id, user_id, content, datetime.now(timezone.utc).isoformat()),
            )
        self._send_json({"ok": True})

    def _handle_edit_forum_comment(self, body: dict[str, Any], user_id: str) -> None:
        comment_id = body.get("comment_id")
        content_value = body.get("content")
        content = content_value.strip() if isinstance(content_value, str) else ""
        if not isinstance(comment_id, str) or not comment_id or not content or len(content) > 3000:
            self._send_json({"error": "El comentari no pot estar buit ni superar els 3.000 caràcters."}, status=400)
            return

        with get_conn() as conn:
            comment = conn.execute(
                "SELECT author_id FROM forum_comments WHERE id = ?", (comment_id,)
            ).fetchone()
            if not comment or comment["author_id"] != user_id:
                self._send_json({"error": "No pots editar aquest comentari."}, status=404)
                return
            conn.execute(
                "UPDATE forum_comments SET content = ? WHERE id = ?",
                (content, comment_id),
            )
        self._send_json({"ok": True})

    def _handle_delete_forum_comment(self, body: dict[str, Any], user_id: str) -> None:
        comment_id = body.get("comment_id")
        if not isinstance(comment_id, str) or not comment_id:
            self._send_json({"error": "Cal indicar el comentari que vols eliminar."}, status=400)
            return

        with get_conn() as conn:
            comment = conn.execute(
                "SELECT author_id FROM forum_comments WHERE id = ?", (comment_id,)
            ).fetchone()
            if not comment or comment["author_id"] != user_id:
                self._send_json({"error": "No pots eliminar aquest comentari."}, status=404)
                return
            conn.execute("DELETE FROM forum_comments WHERE id = ?", (comment_id,))
        self._send_json({"ok": True})

    def _handle_forum_vote(self, body: dict[str, Any], user_id: str) -> None:
        post_id = (body.get("post_id") or "").strip()
        if not post_id:
            self._send_json({"error": "Cal indicar la conversa que vols votar."}, status=400)
            return

        with get_conn() as conn:
            if not conn.execute("SELECT 1 FROM forum_posts WHERE id = ?", (post_id,)).fetchone():
                self._send_json({"error": "La conversa no existeix."}, status=404)
                return
            existing = conn.execute(
                "SELECT 1 FROM forum_votes WHERE post_id = ? AND user_id = ?",
                (post_id, user_id),
            ).fetchone()
            if existing:
                conn.execute("DELETE FROM forum_votes WHERE post_id = ? AND user_id = ?", (post_id, user_id))
                voted = False
            else:
                conn.execute("INSERT INTO forum_votes VALUES (?, ?)", (post_id, user_id))
                voted = True
        self._send_json({"ok": True, "voted": voted})


def run_server(host: str = "127.0.0.1", port: int = 8765) -> None:
    init_db()
    server = ThreadingHTTPServer((host, port), AppHandler)
    print(f"BEATLAS server listening at http://{host}:{port}")
    if host == "0.0.0.0":
        addresses = sorted(
            {
                entry[4][0]
                for entry in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
                if not ipaddress.ip_address(entry[4][0]).is_loopback
                and not ipaddress.ip_address(entry[4][0]).is_link_local
            }
        )
        if addresses:
            for address in addresses:
                print(f"Adreça per al mòbil: http://{address}:{port}")
        print(
            "Si el mòbil dona timeout, crea una regla d'entrada en PowerShell "
            "com a administrador: New-NetFirewallRule -DisplayName "
            f"'BEATLAS LAN TCP {port}' -Direction Inbound -Action Allow "
            f"-Protocol TCP -LocalPort {port} -RemoteAddress LocalSubnet -Profile Any"
        )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Executa el servidor local de BEATLAS.")
    network = parser.add_mutually_exclusive_group()
    network.add_argument("--host", help="Adreça d'escolta (per defecte: 0.0.0.0).")
    network.add_argument("--lan", action="store_true", help="Escolta a totes les interfícies perquè hi accedeixin dispositius de la xarxa.")
    args = parser.parse_args()
    host = args.host or "0.0.0.0"
    run_server(host=host, port=int(os.environ.get("PORT", 8000)))
