"""
ETL & Vector Projection Pipeline (Fase 1)
Genera el mapa generatiu inicial de 4 capes creuant taxonomia de 15 gèneres,
60 subgèneres, vectors multi-etiqueta, coordenades 2D projectades, teranyina
de similitud (artist_edges), discografies per pista (Layer 4) i comunitat.
"""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any

from etl.catalog_data import ARTISTS_SPEC, GENRE_ORDER, GENRES_L1, SUBGENRES_L2
from etl.catalog_extra import EXTRA_ARTISTS_SPEC

ALL_ARTISTS_SPEC = ARTISTS_SPEC + EXTRA_ARTISTS_SPEC

GENRE_BY_ID = {g["id"]: g for g in GENRES_L1}
SUBGENRE_BY_ID = {
    s[0]: {
        "id": s[0],
        "name": s[1],
        "parent_id": s[2],
        "layer": 2,
        "color_hex": s[3],
        "center_x": s[4],
        "center_y": s[5],
        "spread_radius": 155.0,
    }
    for s in SUBGENRES_L2
}


def make_mbid(seed_text: str) -> str:
    """Genera un UUID determinista estil MusicBrainz MBID."""
    h = hashlib.md5(seed_text.encode("utf-8")).hexdigest()
    return f"{h[0:8]}-{h[8:12]}-4{h[13:16]}-8{h[17:20]}-{h[20:32]}"


def normalize_vector(weights: dict[str, float]) -> list[float]:
    vec = [float(weights.get(g, 0.0)) for g in GENRE_ORDER]
    total = sum(vec)
    if total <= 0:
        val = round(1.0 / len(GENRE_ORDER), 4)
        return [val] * len(GENRE_ORDER)
    return [round(v / total, 4) for v in vec]


def project_vector_to_2d(
    vec: list[float],
    subgenre_id: str | None = None,
    jitter_seed: str = "",
    jitter_amp: float = 54.0,
) -> tuple[float, float]:
    """
    Projecta el vector de gènere 15D a coordenades (X, Y) sobre els àncores dels
    gèneres principals i l'àncora del subgènere, amb dispersió determinista.
    """
    x = 0.0
    y = 0.0
    for idx, g_id in enumerate(GENRE_ORDER):
        g = GENRE_BY_ID[g_id]
        x += vec[idx] * g["center_x"]
        y += vec[idx] * g["center_y"]

    if subgenre_id and subgenre_id in SUBGENRE_BY_ID:
        sg = SUBGENRE_BY_ID[subgenre_id]
        x = x * 0.56 + sg["center_x"] * 0.44
        y = y * 0.56 + sg["center_y"] * 0.44

    if jitter_seed:
        digest = hashlib.sha256(jitter_seed.encode("utf-8")).digest()
        angle = (digest[0] / 255.0) * math.tau
        radius = ((digest[1] / 255.0) ** 0.72) * jitter_amp
        x += math.cos(angle) * radius
        y += math.sin(angle) * radius

    return round(x, 2), round(y, 2)


def cosine_similarity(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)


def build_seed_data() -> dict[str, Any]:
    genres = []
    for g in GENRES_L1:
        genres.append({
            "id": g["id"],
            "name": g["name"],
            "parent_id": None,
            "layer": 1,
            "color_hex": g["color_hex"],
            "center_x": g["center_x"],
            "center_y": g["center_y"],
            "spread_radius": g["spread_radius"],
            "description": g["description"],
        })
    for sg in SUBGENRE_BY_ID.values():
        genres.append(sg)

    artists = []
    tracks = []

    for spec in ALL_ARTISTS_SPEC:
        a_mbid = make_mbid(f"artist:{spec['name']}")
        a_vec = normalize_vector(spec["weights"])
        primary_g = GENRE_ORDER[max(range(len(a_vec)), key=lambda i: a_vec[i])]
        ax, ay = project_vector_to_2d(a_vec, spec["sub"], f"a:{spec['name']}", jitter_amp=58.0)

        artists.append({
            "mbid": a_mbid,
            "name": spec["name"],
            "bio": spec["bio"],
            "origin_country": spec["country"],
            "formed_year": spec["year"],
            "primary_genre_id": primary_g,
            "primary_subgenre_id": spec["sub"],
            "coord_x": ax,
            "coord_y": ay,
            "genre_vector": a_vec,
            "bpm_avg": spec["bpm"],
            "energy_avg": spec["energy"],
            "popularity": 82,
        })

        for idx, tr in enumerate(spec["tracks"]):
            title, album, yr, tr_sub, tr_weights, tr_bpm, producer, studio = tr
            t_mbid = make_mbid(f"track:{spec['name']}:{title}")
            t_vec = normalize_vector(tr_weights)
            t_primary_g = GENRE_ORDER[max(range(len(t_vec)), key=lambda i: t_vec[i])]
            raw_tx, raw_ty = project_vector_to_2d(t_vec, tr_sub, f"t:{spec['name']}:{title}", jitter_amp=40.0)
            tx = round(raw_tx * 0.78 + ax * 0.22, 2)
            ty = round(raw_ty * 0.78 + ay * 0.22, 2)

            tracks.append({
                "mbid": t_mbid,
                "artist_mbid": a_mbid,
                "artist_name": spec["name"],
                "title": title,
                "album": album,
                "year": yr,
                "primary_genre_id": t_primary_g,
                "primary_subgenre_id": tr_sub,
                "credits_json": {
                    "producer": producer,
                    "studio": studio,
                    "bpm": tr_bpm,
                    "track_order": idx + 1,
                },
                "coord_x": tx,
                "coord_y": ty,
                "genre_vector": t_vec,
                "bpm": tr_bpm,
                "energy": spec["energy"],
            })

    # Generar teranyina de similitud (artist_edges)
    edges = []
    for i in range(len(artists)):
        sims = []
        for j in range(len(artists)):
            if i == j:
                continue
            sim = cosine_similarity(artists[i]["genre_vector"], artists[j]["genre_vector"])
            if sim > 0.36:
                sims.append((j, sim))
        sims.sort(key=lambda item: item[1], reverse=True)
        for j, sim in sims[:5]:
            a1, a2 = artists[i]["mbid"], artists[j]["mbid"]
            src, tgt = (a1, a2) if a1 < a2 else (a2, a1)
            edges.append({
                "source_mbid": src,
                "target_mbid": tgt,
                "weight": round(sim, 3),
                "shared_listeners": int(round(sim * 12400)),
            })

    unique_edges_map: dict[tuple[str, str], dict[str, Any]] = {}
    for e in edges:
        key = (e["source_mbid"], e["target_mbid"])
        if key not in unique_edges_map or e["weight"] > unique_edges_map[key]["weight"]:
            unique_edges_map[key] = e
    unique_edges = list(unique_edges_map.values())

    track_lookup = {t["title"]: t for t in tracks}

    def pick_tracks(titles: list[str]) -> list[str]:
        return [track_lookup[t]["mbid"] for t in titles if t in track_lookup]

    def centroid_from_tracks(titles: list[str]) -> tuple[float, float, list[float]]:
        chosen = [track_lookup[t] for t in titles if t in track_lookup]
        if not chosen:
            val = round(1.0 / len(GENRE_ORDER), 4)
            return 0.0, 0.0, [val] * len(GENRE_ORDER)
        cx = round(sum(t["coord_x"] for t in chosen) / len(chosen), 2)
        cy = round(sum(t["coord_y"] for t in chosen) / len(chosen), 2)
        vec = [0.0] * len(GENRE_ORDER)
        for t in chosen:
            for idx, v in enumerate(t["genre_vector"]):
                vec[idx] += v
        total = sum(vec) or 1.0
        return cx, cy, [round(v / total, 4) for v in vec]

    profiles_spec = [
        {
            "id": "00000000-0000-4000-8000-000000000001",
            "username": "biel_sonic",
            "display_name": "Biel M.",
            "email": "biel@sonarmap.cat",
            "location": "Barcelona / Girona",
            "bio": "Explorador de producció analògica, shoegaze, IDM i cruïlles sonores.",
            "pronouns": "ell/he",
            "avatar_config": {"bg": "#FAF2D8", "fg": "#4A4A4A", "badge": "Explorador 4-Capes", "noteStyle": "eighth"},
            "featured": [
                "Everything In Its Right Place", "Digital Bath", "Disorder",
                "Only Shallow", "Roygbiv", "Teardrop",
                "Nights", "Malamente", "Heroes",
            ],
            "watchlist": ["Pharaoh's Dance", "On the Nature of Daylight", "Zombie"],
            "karma": {"indie_alt": 45, "idm_bass": 38, "metal_heavy": 30, "experimental_avant": 28},
            "is_me": True,
        },
        {
            "id": "00000000-0000-4000-8000-000000000002",
            "username": "marina_dub",
            "display_name": "Marina Soler",
            "email": "marina@sonarmap.cat",
            "location": "Bristol / Mataró",
            "bio": "Col·leccionista de trip-hop, sintetitzadors Prophet i baixos subgreus.",
            "pronouns": "ella/she",
            "avatar_config": {"bg": "#D7F3F7", "fg": "#2B3A42", "badge": "Bristol Sound", "noteStyle": "double"},
            "featured": ["Teardrop", "Glory Box", "Windowlicker", "Xtal", "Archangel", "Hyperballad"],
            "watchlist": ["The Bells"],
            "karma": {"experimental_avant": 92, "idm_bass": 74},
            "is_me": False,
        },
        {
            "id": "00000000-0000-4000-8000-000000000003",
            "username": "oriol_jazzlab",
            "display_name": "Oriol Coltrane",
            "email": "oriol@sonarmap.cat",
            "location": "Terrassa",
            "bio": "Arxiver de vinils Blue Note & Impulse! Pregunta'm sobre harmonització modal.",
            "pronouns": "ell/he",
            "avatar_config": {"bg": "#FFE8A3", "fg": "#3B2F18", "badge": "Especialista Modal", "noteStyle": "eighth"},
            "featured": ["So What", "Pharaoh's Dance", "Giant Steps", "Journey in Satchidananda", "Chameleon", "The Girl from Ipanema"],
            "watchlist": ["Blackstar"],
            "karma": {"jazz_impro": 120, "latin_global": 40},
            "is_me": False,
        },
        {
            "id": "00000000-0000-4000-8000-000000000004",
            "username": "nuria_doom",
            "display_name": "Núria Riffs",
            "email": "nuria@sonarmap.cat",
            "location": "Sabadell",
            "bio": "Amplificadors a vàlvules, fuzz Big Muff, doom metal i post-hardcore DIY.",
            "pronouns": "ella/she",
            "avatar_config": {"bg": "#F9D0C9", "fg": "#4A1C17", "badge": "Fuzz & Vàlvules", "noteStyle": "eighth"},
            "featured": ["Paranoid", "Master of Puppets", "My Own Summer (Shove It)", "Waiting Room", "Smells Like Teen Spirit", "Dragonaut"],
            "watchlist": ["Vitamin C"],
            "karma": {"metal_heavy": 115, "punk_postpunk": 65},
            "is_me": False,
        },
        {
            "id": "00000000-0000-4000-8000-000000000005",
            "username": "kofi_grooves",
            "display_name": "Kofi Mensah",
            "email": "kofi@sonarmap.cat",
            "location": "Londres / Lleida",
            "bio": "MPC3000 swing, afrobeat dels 70, bossa nova i sampling de jazz.",
            "pronouns": "ell/he",
            "avatar_config": {"bg": "#FFE0B2", "fg": "#4E2A00", "badge": "Beatmaker MPC", "noteStyle": "double"},
            "featured": ["Don't Cry", "Alright", "Accordion", "Zombie", "Water No Get Enemy", "On & On"],
            "watchlist": ["SAOKO"],
            "karma": {"hiphop_rap": 98, "latin_global": 60, "soul_funk": 55},
            "is_me": False,
        },
        {
            "id": "00000000-0000-4000-8000-000000000006",
            "username": "clara_cambra",
            "display_name": "Clara Valls",
            "email": "clara@sonarmap.cat",
            "location": "Girona",
            "bio": "Violoncel·lista i investigadora en minimalisme, ambient generatiu i folk acústic.",
            "pronouns": "ella/she",
            "avatar_config": {"bg": "#D5DAF8", "fg": "#1F2654", "badge": "Minimal & Cambra", "noteStyle": "eighth"},
            "featured": ["On the Nature of Daylight", "Spring 1", "1/1", "Merry Christmas Mr. Lawrence", "River Man", "Vestida de nit"],
            "watchlist": ["Avril 14th"],
            "karma": {"classical_ambient": 130, "folk_roots": 42},
            "is_me": False,
        },
        {
            "id": "00000000-0000-4000-8000-000000000007",
            "username": "alex_909",
            "display_name": "Àlex Techno",
            "email": "alex@sonarmap.cat",
            "location": "Berlín / València",
            "bio": "Caixes de ritmes TR-909, àcid analògic i història del techno de Detroit.",
            "pronouns": "elli/they",
            "avatar_config": {"bg": "#B2EBF2", "fg": "#004D56", "badge": "Detroit 909", "noteStyle": "double"},
            "featured": ["The Bells", "Changes of Life", "Da Funk", "Trans-Europe Express", "Autobahn", "Open Eye Signal"],
            "watchlist": ["Windowlicker"],
            "karma": {"electronic_club": 110, "synth_pop": 30},
            "is_me": False,
        },
    ]

    profiles = []
    for p in profiles_spec:
        px, py, tvec = centroid_from_tracks(p["featured"])
        profiles.append({
            "id": p["id"],
            "username": p["username"],
            "display_name": p["display_name"],
            "email": p["email"],
            "location": p["location"],
            "bio": p["bio"],
            "pronouns": p["pronouns"],
            "avatar_config": p["avatar_config"],
            "ui_theme": {"accent": "#FAF2D8", "surface": "#2A2A2A", "bg": "#121212"},
            "pos_x": px,
            "pos_y": py,
            "taste_vector": tvec,
            "karma_by_genre": p["karma"],
            "privacy_settings": {"show_my_avatar": True, "see_other_avatars": True},
            "featured_tracks": pick_tracks(p["featured"]),
            "watchlist_tracks": pick_tracks(p["watchlist"]),
            "is_me": p["is_me"],
        })

    reviews = [
        {
            "id": make_mbid("rev:1"),
            "user_id": profiles[0]["id"],
            "target_mbid": track_lookup["Everything In Its Right Place"]["mbid"],
            "target_type": "track",
            "rating": 5,
            "proposed_tags": ["idm_bass", "experimental_avant"],
            "content": "El compàs 10/4 sobre el Prophet-5 i els talls vocals de Nigel Godrich marquen el gir electrònic definitiu del grup.",
            "production_notes": "Prophet-5 direct to tape + Korg Kaoss Pad vocal sampling.",
            "is_verified": True,
            "status": "verified",
            "vector_distance": 0.08,
        },
        {
            "id": make_mbid("rev:2"),
            "user_id": profiles[2]["id"],
            "target_mbid": track_lookup["Pharaoh's Dance"]["mbid"],
            "target_type": "track",
            "rating": 5,
            "proposed_tags": ["jazz_impro", "experimental_avant"],
            "content": "Teo Macero va muntar la peça tallant i enganxant cintes magnètiques de múltiples preses com un collage electrònic abans dels DAW.",
            "production_notes": "2 bateries, baix elèctric + contrabaix, doble Fender Rhodes i tape splicing.",
            "is_verified": True,
            "status": "verified",
            "vector_distance": 0.05,
        },
        {
            "id": make_mbid("rev:3"),
            "user_id": profiles[3]["id"],
            "target_mbid": track_lookup["Paranoid"]["mbid"],
            "target_type": "track",
            "rating": 5,
            "proposed_tags": ["metal_heavy"],
            "content": "Composta en 25 minuts per omplir l'àlbum; guitarra Gibson SG amb pastilles P90 i amplificació Laney Supergroup.",
            "production_notes": "Gravat gairebé en directe a Regent Sound Studios en 4 dies.",
            "is_verified": True,
            "status": "verified",
            "vector_distance": 0.03,
        },
        {
            "id": make_mbid("rev:4"),
            "user_id": profiles[1]["id"],
            "target_mbid": track_lookup["Teardrop"]["mbid"],
            "target_type": "track",
            "rating": 5,
            "proposed_tags": ["experimental_avant", "idm_bass"],
            "content": "Clavecí samplejat, pols cardíac en loop i la veu etèria d'Elizabeth Fraser.",
            "production_notes": "Akai S3000XL + clavecí acústic amb microfonia propera.",
            "is_verified": True,
            "status": "verified",
            "vector_distance": 0.09,
        },
    ]

    follows = [
        {"follower_id": profiles[0]["id"], "following_id": profiles[1]["id"]},
        {"follower_id": profiles[0]["id"], "following_id": profiles[2]["id"]},
        {"follower_id": profiles[1]["id"], "following_id": profiles[0]["id"]},
        {"follower_id": profiles[4]["id"], "following_id": profiles[0]["id"]},
    ]

    messages = [
        {
            "id": make_mbid("msg:1"),
            "sender_id": profiles[1]["id"],
            "receiver_id": profiles[0]["id"],
            "content": "He vist que el teu avatar és molt a prop de la frontera Shoegaze / IDM! Has escoltat com Portishead tracta les cintes a Dummy?",
            "context_track_mbid": track_lookup["Glory Box"]["mbid"],
            "context_artist_mbid": None,
            "created_at": "2026-11-26T10:15:00Z",
        },
        {
            "id": make_mbid("msg:2"),
            "sender_id": profiles[2]["id"],
            "receiver_id": profiles[0]["id"],
            "content": "Si vols explorar la zona Jazz Fusion venint des de Radiohead, comença per aquest tema de Miles Davis i fixa't en els talls de cinta de Teo Macero.",
            "context_track_mbid": track_lookup["Pharaoh's Dance"]["mbid"],
            "context_artist_mbid": None,
            "created_at": "2026-11-26T11:05:00Z",
        },
    ]

    return {
        "genres": genres,
        "artists": artists,
        "tracks": tracks,
        "artist_edges": unique_edges,
        "profiles": profiles,
        "reviews": reviews,
        "follows": follows,
        "messages": messages,
    }


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    data_dir = root / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    out_path = data_dir / "seed_data.json"

    payload = build_seed_data()
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"Generated {out_path}: "
        f"{len(payload['genres'])} genres/subgenres, "
        f"{len(payload['artists'])} artists, "
        f"{len(payload['tracks'])} tracks, "
        f"{len(payload['artist_edges'])} edges, "
        f"{len(payload['profiles'])} profiles."
    )


if __name__ == "__main__":
    main()
