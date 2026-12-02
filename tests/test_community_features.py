import base64
import gc
import gzip
import http.cookiejar
import io
import json
import shutil
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from unittest.mock import patch

from etl import musicbrainz
import server


class CommunityFeatureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original_paths = server.DB_PATH, server.DATA_DIR, server.SEED_PATH
        cls.temp_dir = tempfile.TemporaryDirectory()
        server.DB_PATH = Path(cls.temp_dir.name) / "test.db"
        server.DATA_DIR = Path(cls.temp_dir.name)
        server.SEED_PATH = Path(cls.temp_dir.name) / "seed_data.json"
        if cls.original_paths[2].is_file():
            shutil.copyfile(cls.original_paths[2], server.SEED_PATH)
        server.init_db()

        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.AppHandler)
        cls.server_thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.base_url = "http://127.0.0.1:%s" % cls.httpd.server_address[1]

        suffix = uuid.uuid4().hex[:8]
        cls.author = cls._client()
        cls.other_user = cls._client()
        status, _ = cls._request(
            cls.author,
            "/api/auth/register",
            {"username": "author_" + suffix, "password": "testing-password-123"},
        )
        if status != 200:
            raise RuntimeError("Could not register the test author")
        status, _ = cls._request(
            cls.other_user,
            "/api/auth/register",
            {"username": "other_" + suffix, "password": "testing-password-123"},
        )
        if status != 200:
            raise RuntimeError("Could not register the second test user")
        cls.author_id = cls._request(cls.author, "/api/bootstrap")[1]["me"]["id"]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.server_thread.join(timeout=3)
        server.DB_PATH, server.DATA_DIR, server.SEED_PATH = cls.original_paths
        gc.collect()
        cls.temp_dir.cleanup()

    @classmethod
    def _client(cls):
        cookies = http.cookiejar.CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookies))

    @classmethod
    def _request(cls, client, path, body=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            cls.base_url + path,
            data=data,
            headers={"Content-Type": "application/json"},
        )
        try:
            with client.open(request) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            try:
                return error.code, json.loads(error.read().decode("utf-8"))
            finally:
                error.close()

    def test_bootstrap_limits_tracks_to_four_per_artist(self):
        with server.get_conn() as conn:
            sample = dict(conn.execute("SELECT * FROM tracks LIMIT 1").fetchone())
            artist_id = sample["artist_mbid"]
            for index in range(3):
                track = dict(sample)
                track.update(
                    mbid=f"extra-track-{index}",
                    title=f"Extra track {index}",
                    album=f"Extra album {index}",
                    year=2020 + index,
                )
                conn.execute(
                    """
                    INSERT INTO tracks (
                        mbid, artist_mbid, artist_name, title, album, year,
                        primary_genre_id, primary_subgenre_id, credits_json,
                        coord_x, coord_y, genre_vector, bpm, energy
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    tuple(track[key] for key in (
                        "mbid", "artist_mbid", "artist_name", "title", "album", "year",
                        "primary_genre_id", "primary_subgenre_id", "credits_json",
                        "coord_x", "coord_y", "genre_vector", "bpm", "energy",
                    )),
                )
            payload = server.get_bootstrap_payload(conn, self.author_id)

        artist_tracks = [track for track in payload["tracks"] if track["artist_mbid"] == artist_id]
        self.assertEqual(len(artist_tracks), 4)

        request = urllib.request.Request(
            self.base_url + "/api/bootstrap",
            headers={"Accept-Encoding": "gzip"},
        )
        with self.author.open(request) as response:
            self.assertEqual(response.headers.get("Content-Encoding"), "gzip")
            compressed_payload = gzip.decompress(response.read())
        compressed_data = json.loads(compressed_payload.decode("utf-8"))
        self.assertLessEqual(
            sum(track["artist_mbid"] == artist_id for track in compressed_data["tracks"]),
            4,
        )

    def test_public_profile_includes_featured_tracks_without_private_fields(self):
        other_bootstrap = self._request(self.other_user, "/api/bootstrap")[1]
        track = other_bootstrap["tracks"][0]
        other_profile_id = other_bootstrap["me"]["id"]
        status, _ = self._request(
            self.other_user,
            "/api/profile/toggle-featured",
            {"track_mbid": track["mbid"]},
        )
        self.assertEqual(status, 200)

        status, payload = self._request(self.author, f"/api/profiles/{other_profile_id}")
        self.assertEqual(status, 200)
        self.assertEqual(payload["profile"]["username"], other_bootstrap["me"]["username"])
        self.assertEqual(payload["featured_tracks"][0]["mbid"], track["mbid"])
        self.assertNotIn("email", payload["profile"])
        self.assertNotIn("watchlist_tracks", payload["profile"])
        self.assertNotIn("privacy_settings", payload["profile"])

        status, missing = self._request(self.author, f"/api/profiles/{uuid.uuid4()}")
        self.assertEqual(status, 404)
        self.assertIn("error", missing)

    def test_catalog_image_endpoint_returns_exact_artist_match_and_caches_it(self):
        with server.get_conn() as conn:
            artist = conn.execute("SELECT mbid, name FROM artists LIMIT 1").fetchone()
        image_url = "https://thumb.wikimedia.org/wikipedia/commons/thumb/file/960px-example.jpg"
        payload = {
            "query": {
                "pages": {
                    "123": {
                        "title": artist["name"],
                        "thumbnail": {"source": image_url, "width": 800, "height": 600},
                    }
                }
            }
        }
        server.CATALOG_IMAGE_CACHE.clear()
        with patch("server.urlopen", return_value=io.BytesIO(json.dumps(payload).encode())) as upstream:
            path = f"/api/catalog/image?kind=artist&mbid={artist['mbid']}"
            status, response = self._request(self.author, path)
            self.assertEqual((status, response["url"]), (200, image_url))
            self.assertEqual(self._request(self.author, path)[1]["url"], image_url)
        upstream.assert_called_once()

    def test_catalog_image_endpoint_returns_exact_track_match(self):
        with server.get_conn() as conn:
            track = conn.execute("SELECT mbid, title, artist_name FROM tracks LIMIT 1").fetchone()
        image_url = "https://is1-ssl.mzstatic.com/image/example/600x600bb.jpg"
        payload = {
            "results": [
                {
                    "trackName": track["title"],
                    "artistName": track["artist_name"],
                    "artworkUrl100": image_url.replace("600x600", "100x100"),
                }
            ]
        }
        server.CATALOG_IMAGE_CACHE.clear()
        with patch("server.urlopen", return_value=io.BytesIO(json.dumps(payload).encode())):
            status, response = self._request(
                self.author,
                f"/api/catalog/image?kind=track&mbid={track['mbid']}",
            )
        self.assertEqual((status, response["url"]), (200, image_url))

    def test_static_assets_are_compressed_and_revalidated(self):
        request = urllib.request.Request(
            self.base_url + "/js/forumView.js",
            headers={"Accept-Encoding": "gzip"},
        )
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.version, 11)
            self.assertEqual(response.headers.get("Content-Encoding"), "gzip")
            self.assertEqual(response.headers.get("Vary"), "Accept-Encoding")
            etag = response.headers["ETag"]
            self.assertIn(b"forum-community-banner", gzip.decompress(response.read()))

        identity_request = urllib.request.Request(
            self.base_url + "/js/forumView.js",
            headers={"Accept-Encoding": "identity"},
        )
        with urllib.request.urlopen(identity_request) as response:
            self.assertIsNone(response.headers.get("Content-Encoding"))
            self.assertEqual(response.headers.get("Vary"), "Accept-Encoding")

        request = urllib.request.Request(
            self.base_url + "/js/forumView.js",
            headers={"Accept-Encoding": "gzip", "If-None-Match": etag},
        )
        with self.assertRaises(urllib.error.HTTPError) as response:
            urllib.request.urlopen(request)
        self.assertEqual(response.exception.code, 304)
        response.exception.close()

    def test_profile_images_are_persisted_and_require_authentication(self):
        image = (
            b"\xff\xd8\xff\xc0\x00\x11\x08"
            + (100).to_bytes(2, "big")
            + (128).to_bytes(2, "big")
            + b"\x03\x01\x11\x00\x02\x11\x00\x03\x11\x00\xff\xd9"
        )
        image_data = "data:image/jpeg;base64," + base64.b64encode(image).decode("ascii")
        invalid_data = "data:image/jpeg;base64," + base64.b64encode(b"not a jpeg").decode("ascii")
        self.assertEqual(
            self._request(
                self.author,
                "/api/profile/image",
                {"kind": "avatar", "image_data": invalid_data},
            )[0],
            400,
        )
        status, response = self._request(
            self.author,
            "/api/profile/image",
            {"kind": "avatar", "image_data": image_data},
        )
        self.assertEqual(status, 200)
        avatar_url = response["bootstrap"]["me"]["avatar_image_url"]
        self.assertRegex(avatar_url, rf"^/media/profile/{self.author_id}/avatar\?v=\d+$")

        with self.other_user.open(self.base_url + avatar_url) as image_response:
            self.assertEqual(image_response.headers.get("Content-Type"), "image/jpeg")
            self.assertEqual(image_response.read(), image)

        unauthenticated = self._client()
        with self.assertRaises(urllib.error.HTTPError) as response:
            unauthenticated.open(self.base_url + avatar_url)
        self.assertEqual(response.exception.code, 401)
        response.exception.close()

        updated_image = image[:7] + (101).to_bytes(2, "big") + image[9:]
        updated_image_data = "data:image/jpeg;base64," + base64.b64encode(updated_image).decode("ascii")
        status, response = self._request(
            self.author,
            "/api/profile/image",
            {"kind": "avatar", "image_data": updated_image_data},
        )
        self.assertEqual(status, 200)
        updated_avatar_url = response["bootstrap"]["me"]["avatar_image_url"]
        self.assertNotEqual(updated_avatar_url, avatar_url)
        with self.other_user.open(self.base_url + updated_avatar_url) as image_response:
            self.assertEqual(image_response.read(), updated_image)

        status, response = self._request(
            self.author,
            "/api/profile/image",
            {"kind": "cover", "image_data": image_data},
        )
        self.assertEqual(status, 200)
        cover_url = response["bootstrap"]["me"]["cover_image_url"]
        self.assertRegex(cover_url, rf"^/media/profile/{self.author_id}/cover\?v=\d+$")
        with self.other_user.open(self.base_url + cover_url) as image_response:
            self.assertEqual(image_response.read(), image)

        self.assertEqual(
            self._request(self.author, "/api/profile/image", {"kind": "avatar", "remove": True})[0],
            200,
        )
        self.assertIsNone(self._request(self.author, "/api/bootstrap")[1]["me"]["avatar_image_url"])
        self.assertEqual(
            self._request(self.author, "/api/profile/image", {"kind": "cover", "remove": True})[0],
            200,
        )
        self.assertIsNone(self._request(self.author, "/api/bootstrap")[1]["me"]["cover_image_url"])

        with self.assertRaises(urllib.error.HTTPError) as response:
            self.author.open(self.base_url + avatar_url)
        self.assertEqual(response.exception.code, 404)
        response.exception.close()

    def test_registered_users_exchange_editable_messages(self):
        other_id = self._request(self.other_user, "/api/bootstrap")[1]["me"]["id"]
        matches = self._request(self.author, "/api/chat/matches?mode=affinity")[1]["matches"]
        self.assertTrue(next(match for match in matches if match["id"] == other_id)["is_registered"])

        status, _ = self._request(
            self.author,
            "/api/messages",
            {"receiver_id": other_id, "content": "Direct message"},
        )
        self.assertEqual(status, 200)
        other_bootstrap = self._request(self.other_user, "/api/bootstrap")[1]
        self.assertFalse(
            any(
                follow["follower_id"] == other_id and follow["following_id"] == self.author_id
                for follow in other_bootstrap["follows"]
            )
        )
        inbox_response = self._request(self.other_user, "/api/messages")[1]
        self.assertEqual([message["content"] for message in inbox_response["messages"]], ["Direct message"])
        inbox_peer = next(profile for profile in inbox_response["profiles"] if profile["id"] == self.author_id)
        self.assertNotIn("email", inbox_peer)
        thread = self._request(self.other_user, "/api/messages?peer_id=" + self.author_id)[1]["messages"]
        self.assertEqual(len(thread), 1)
        self.assertEqual(thread[0]["content"], "Direct message")
        message_id = thread[0]["id"]

        status, _ = self._request(
            self.other_user,
            "/api/messages/edit",
            {"message_id": message_id, "content": "Not the author"},
        )
        self.assertEqual(status, 404)
        self.assertEqual(
            self._request(
                self.author,
                "/api/messages/edit",
                {"message_id": message_id, "content": "Edited message"},
            )[0],
            200,
        )
        thread = self._request(self.other_user, "/api/messages?peer_id=" + self.author_id)[1]["messages"]
        self.assertEqual(thread[0]["content"], "Edited message")

        self.assertEqual(
            self._request(self.other_user, "/api/messages/delete", {"message_id": message_id})[0],
            404,
        )
        self.assertEqual(
            self._request(self.author, "/api/messages/delete", {"message_id": message_id})[0],
            200,
        )
        self.assertEqual(
            self._request(self.other_user, "/api/messages?peer_id=" + self.author_id)[1]["messages"],
            [],
        )

    def test_forum_crud_is_limited_to_the_author(self):
        category = "G\u00e8neres"
        self.assertEqual(
            self._request(
                self.author,
                "/api/forum/posts",
                {"category": category, "title": "Original post", "content": "Original text"},
            )[0],
            200,
        )
        posts = self._request(self.author, "/api/forum/posts")[1]["posts"]
        post_id = next(post["id"] for post in posts if post["title"] == "Original post")
        self.assertEqual(
            self._request(
                self.author,
                "/api/forum/comments",
                {"post_id": post_id, "content": "Original comment"},
            )[0],
            200,
        )
        comments = self._request(self.author, "/api/forum/comments?post_id=" + post_id)[1]["comments"]
        comment_id = comments[0]["id"]

        self.assertEqual(
            self._request(
                self.other_user,
                "/api/forum/posts/edit",
                {"post_id": post_id, "category": category, "title": "No", "content": "No"},
            )[0],
            404,
        )
        self.assertEqual(
            self._request(
                self.other_user,
                "/api/forum/posts/delete",
                {"post_id": post_id},
            )[0],
            404,
        )
        self.assertEqual(
            self._request(
                self.other_user,
                "/api/forum/comments/edit",
                {"comment_id": comment_id, "content": "Not the author"},
            )[0],
            404,
        )
        self.assertEqual(
            self._request(
                self.other_user,
                "/api/forum/comments/delete",
                {"comment_id": comment_id},
            )[0],
            404,
        )
        self.assertEqual(
            self._request(
                self.author,
                "/api/forum/posts/edit",
                {"post_id": post_id, "category": "Artistes", "title": "Edited post", "content": "Edited text"},
            )[0],
            200,
        )
        self.assertEqual(
            self._request(
                self.author,
                "/api/forum/comments/edit",
                {"comment_id": comment_id, "content": "Edited comment"},
            )[0],
            200,
        )
        updated_post = next(
            post for post in self._request(self.author, "/api/forum/posts")[1]["posts"]
            if post["id"] == post_id
        )
        updated_comment = self._request(
            self.author, "/api/forum/comments?post_id=" + post_id
        )[1]["comments"][0]
        self.assertEqual(updated_post["title"], "Edited post")
        self.assertEqual(updated_comment["content"], "Edited comment")

        self.assertEqual(self._request(self.author, "/api/forum/posts/delete", {"post_id": post_id})[0], 200)
        self.assertEqual(self._request(self.author, "/api/forum/comments?post_id=" + post_id)[1]["comments"], [])

    def test_musicbrainz_import_adds_discography_without_resetting_users(self):
        artist_mbid = str(uuid.uuid4())
        release_mbid = str(uuid.uuid4())
        recording_mbid = str(uuid.uuid4())
        genre_id = self._request(self.author, "/api/bootstrap")[1]["genres"][0]["id"]
        artist = {
            "id": artist_mbid,
            "name": "Imported Demo Artist",
            "country": "ES",
            "life-span": {"begin": "2001"},
        }
        releases = [
            {
                "id": release_mbid,
                "title": "First Album",
                "date": "2020-05-01",
                "tracks": [
                    {
                        "recording_mbid": recording_mbid,
                        "title": "First Song",
                        "medium_position": 1,
                        "track_position": 1,
                    }
                ],
            }
        ]
        with patch.object(server, "validate_musicbrainz_config"), patch.object(
            server, "fetch_artist_discography", return_value=(artist, releases)
        ):
            status, response = self._request(
                self.author,
                "/api/catalog/import",
                {"artist_mbid": artist_mbid, "genre_id": genre_id},
            )
            self.assertEqual(status, 200)
            self.assertEqual(response["catalog"]["track_count"], 1)
            self.assertEqual(response["catalog"]["release_count"], 1)
            self.assertTrue(
                any(item["name"] == "Imported Demo Artist" for item in response["bootstrap"]["artists"])
            )
            self.assertTrue(
                any(item["title"] == "First Song" for item in response["bootstrap"]["tracks"])
            )

            status, second_response = self._request(
                self.author,
                "/api/catalog/import",
                {"artist_mbid": artist_mbid, "genre_id": genre_id},
            )
            self.assertEqual(status, 200)
            self.assertEqual(second_response["catalog"]["track_count"], 1)

        with server.get_conn() as conn:
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM artists WHERE mbid = ?", (artist_mbid,)).fetchone()[0],
                1,
            )
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM tracks WHERE artist_mbid = ?", (artist_mbid,)).fetchone()[0],
                1,
            )
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM auth_users").fetchone()[0],
                2,
            )

    def test_musicbrainz_search_marks_local_name_matches(self):
        with server.get_conn() as conn:
            artist_name = conn.execute("SELECT name FROM artists LIMIT 1").fetchone()["name"]
        with patch.object(
            server,
            "search_artists",
            return_value=[
                {
                    "id": str(uuid.uuid4()),
                    "name": artist_name,
                    "country": "ES",
                    "disambiguation": "",
                    "type": "Group",
                    "score": 100,
                }
            ],
        ):
            status, response = self._request(self.author, "/api/catalog/search?q=artist")
        self.assertEqual(status, 200)
        self.assertTrue(response["artists"][0]["local_name_match"])
        self.assertFalse(response["artists"][0]["already_imported"])

    def test_musicbrainz_import_links_an_exact_local_artist(self):
        artist_mbid = str(uuid.uuid4())
        with server.get_conn() as conn:
            local = conn.execute("SELECT mbid, name FROM artists LIMIT 1").fetchone()
            artist_count = conn.execute("SELECT COUNT(*) FROM artists").fetchone()[0]
        artist = {"id": artist_mbid, "name": local["name"], "life-span": {}}
        with patch.object(server, "fetch_artist_discography", return_value=(artist, [])):
            result = server.import_musicbrainz_artist(artist_mbid, allow_create=False)
        self.assertEqual(result["artist_mbid"], local["mbid"])
        with server.get_conn() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM artists").fetchone()[0], artist_count)
            self.assertEqual(
                conn.execute(
                    "SELECT internal_artist_mbid FROM musicbrainz_artist_links WHERE musicbrainz_mbid = ?",
                    (artist_mbid,),
                ).fetchone()["internal_artist_mbid"],
                local["mbid"],
            )

    def test_musicbrainz_client_paginates_complete_release_tracks(self):
        artist_mbid = str(uuid.uuid4())
        recording_mbid = str(uuid.uuid4())
        artist = {"id": artist_mbid, "name": "Paged Artist"}
        first_page = {
            "release-count": 2,
            "releases": [
                {
                    "id": str(uuid.uuid4()),
                    "title": "First Release",
                    "date": "2000",
                    "media": [
                        {
                            "tracks": [
                                {
                                    "position": 1,
                                    "title": "First Track",
                                    "recording": {"id": recording_mbid},
                                }
                            ]
                        }
                    ],
                }
            ],
        }
        second_page = {
            "release-count": 2,
            "releases": [{"id": str(uuid.uuid4()), "title": "Second Release", "media": []}],
        }
        with patch.object(
            musicbrainz,
            "_request_json",
            side_effect=[artist, first_page, second_page],
        ) as request:
            fetched_artist, releases = musicbrainz.fetch_artist_discography(artist_mbid)
        self.assertEqual(fetched_artist["name"], "Paged Artist")
        self.assertEqual(len(releases), 2)
        self.assertEqual(releases[0]["tracks"][0]["recording_mbid"], recording_mbid)
        self.assertEqual(request.call_args_list[1].args[1]["offset"], 0)
        self.assertEqual(request.call_args_list[2].args[1]["offset"], 1)


if __name__ == "__main__":
    unittest.main()
