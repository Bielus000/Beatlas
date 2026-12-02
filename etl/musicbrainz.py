"""Client for the public MusicBrainz metadata API."""

from __future__ import annotations

import json
import os
import re
import threading
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


API_ROOT = "https://musicbrainz.org/ws/2"
DEFAULT_CONTACT = "http://127.0.0.1:8765"
MBID_PATTERN = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
_request_lock = threading.Lock()
_last_request_at = 0.0


class MusicBrainzError(Exception):
    """A configuration or upstream API error suitable for showing to the user."""


class MusicBrainzInputError(MusicBrainzError):
    """Invalid or ambiguous catalog input."""


def validate_config() -> None:
    contact = _contact_info()
    if "\r" in contact or "\n" in contact or not contact.startswith(("mailto:", "http://", "https://")):
        raise MusicBrainzError("MUSICBRAINZ_CONTACT ha de ser un URL o una adreça mailto vàlida.")


def _contact_info() -> str:
    return os.environ.get("MUSICBRAINZ_CONTACT", "").strip() or DEFAULT_CONTACT


def is_valid_mbid(value: str) -> bool:
    return bool(MBID_PATTERN.fullmatch(value))


def _request_json(resource: str, params: dict[str, str | int]) -> dict[str, Any]:
    global _last_request_at

    validate_config()
    query = urlencode(params)
    request = Request(
        f"{API_ROOT}/{resource}?{query}",
        headers={
            "Accept": "application/json",
            "User-Agent": f"BEATLAS/1.0 ({_contact_info()})",
        },
    )

    with _request_lock:
        delay = 1.0 - (time.monotonic() - _last_request_at)
        if delay > 0:
            time.sleep(delay)
        try:
            with urlopen(request, timeout=25) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            error.close()
            raise MusicBrainzError(f"MusicBrainz ha respost amb HTTP {error.code}.") from error
        except URLError as error:
            raise MusicBrainzError(f"No s'ha pogut connectar amb MusicBrainz: {error.reason}.") from error
        except TimeoutError as error:
            raise MusicBrainzError("La connexió amb MusicBrainz ha superat el temps límit.") from error
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise MusicBrainzError("MusicBrainz ha retornat una resposta JSON no vàlida.") from error
        finally:
            _last_request_at = time.monotonic()

    if not isinstance(payload, dict):
        raise MusicBrainzError("MusicBrainz ha retornat una resposta inesperada.")
    return payload


def search_artists(query: str, limit: int = 8) -> list[dict[str, Any]]:
    query = query.strip()
    if len(query) < 2:
        return []
    if len(query) > 100:
        raise MusicBrainzInputError("La cerca no pot superar els 100 caràcters.")

    payload = _request_json("artist", {"query": query, "fmt": "json", "limit": limit})
    results = []
    for artist in payload.get("artists", []):
        area = artist.get("area") or artist.get("begin-area") or {}
        results.append(
            {
                "id": artist.get("id", ""),
                "name": artist.get("name", ""),
                "country": artist.get("country") or area.get("name", ""),
                "disambiguation": artist.get("disambiguation", ""),
                "type": artist.get("type", ""),
                "score": artist.get("score", 0),
            }
        )
    return results


def fetch_artist_discography(
    artist_mbid: str, artist_data: dict[str, Any] | None = None
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    if not is_valid_mbid(artist_mbid):
        raise MusicBrainzInputError("L'identificador de MusicBrainz no és vàlid.")

    artist = artist_data or _request_json(f"artist/{quote(artist_mbid, safe='')}", {"fmt": "json"})
    if artist.get("id") not in (None, artist_mbid):
        raise MusicBrainzInputError("Les dades de l'artista no coincideixen amb l'identificador.")
    releases: list[dict[str, Any]] = []
    offset = 0
    release_count = 1

    while offset < release_count:
        page = _request_json(
            "release",
            {
                "artist": artist_mbid,
                "inc": "recordings",
                "fmt": "json",
                "limit": 100,
                "offset": offset,
            },
        )
        page_releases = page.get("releases", [])
        if not isinstance(page_releases, list) or not page_releases:
            break
        release_count = int(page.get("release-count", offset + len(page_releases)))

        for release in page_releases:
            tracks = []
            for medium_index, medium in enumerate(release.get("media", []), start=1):
                for track in medium.get("tracks", []):
                    recording = track.get("recording") or {}
                    recording_mbid = recording.get("id") or track.get("id")
                    title = track.get("title") or recording.get("title") or ""
                    if not recording_mbid or not title:
                        continue
                    tracks.append(
                        {
                            "recording_mbid": recording_mbid,
                            "title": title,
                            "medium_position": medium_index,
                            "track_position": track.get("position") or track.get("number") or 0,
                        }
                    )
            releases.append(
                {
                    "id": release.get("id", ""),
                    "title": release.get("title") or "Àlbum sense títol",
                    "date": release.get("date", ""),
                    "tracks": tracks,
                }
            )

        offset += len(page_releases)

    return artist, releases
