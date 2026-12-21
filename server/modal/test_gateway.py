"""Quota and job tests with no Modal account or GPU."""
import asyncio
import gzip
from queue import Empty
import base64
import hashlib
import unittest
from unittest.mock import ANY, AsyncMock, Mock, patch

from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from gateway import create_api, PER_INSTALL, TOTAL, PART


def score_queue(data):
    parts = {"receipt": data}

    async def iterate(*, partition):
        if partition in parts:
            yield parts[partition]

    queue = Mock()
    queue.iterate.aio = iterate
    queue.get.aio = AsyncMock(side_effect=lambda partition, block: parts.pop(partition, None))
    queue.put.aio = AsyncMock(side_effect=OSError("queue write failed"))
    return queue


class GatewayTest(unittest.TestCase):
    def setUp(self):
        self.store = {}
        from datetime import date
        clock = patch("gateway.today", return_value=date(2027, 1, 1))
        self.clock = clock.start()
        self.addCleanup(clock.stop)
        backend = Mock()

        def put(key, value, skip_if_exists=False):
            if skip_if_exists and key in self.store:
                return False
            self.store[key] = value
            return True

        backend.contains.aio = AsyncMock(side_effect=self.store.__contains__)
        backend.put.aio = AsyncMock(side_effect=put)
        backend.get.aio = AsyncMock(side_effect=self.store.get)
        backend.pop.aio = AsyncMock(side_effect=self.store.pop)
        self.backend = backend
        self.worker = Mock()
        self.call = Mock(object_id="test")
        self.worker.spawn.aio = AsyncMock(return_value=self.call)
        self.call.cancel.aio = AsyncMock()
        self.call.get.aio = AsyncMock(side_effect=TimeoutError())
        lookup = patch("gateway.modal.FunctionCall.from_id", return_value=self.call)
        lookup.start()
        self.addCleanup(lookup.stop)
        self.client = TestClient(create_api(self.worker, backend))

    @patch("gateway.upload_lyrics", new_callable=AsyncMock)
    def test_file_lyrics_are_private_optional_and_use_measured_duration(self, lookup):
        from urllib.parse import quote
        import json
        song = {"artist": "Артист", "title": "Песня"}
        lookup.return_value = {"source": "LRCLIB", "lines": [
            {"text": "first line", "start": 2}, {"text": "last line", "start": 10}]}
        res = self.client.post("/v1", headers={"X-Install": "a"*32, "X-Lyrics": "1",
                              "X-Track": quote(json.dumps(song, ensure_ascii=False))},
                              files={"audio": ("audio", b"ID3" + bytes(4096))})
        self.assertEqual(set(res.json()), {"job"})
        self.call.get.aio.side_effect = ["receipt"]
        auth = {"X-Job": res.json()["job"]}
        scores = score_queue(gzip.compress(b'{"duration":180,"stemScore":{"notes":[{}]}}'))
        with patch("gateway.modal.Queue.from_name", return_value=scores):
            first = self.client.get("/v1", headers=auth)
            self.assertEqual(first.json()["lyricsSource"], "LRCLIB")
            self.assertEqual(first.json()["lyricWords"][0]["word"], "first")
            lookup.assert_awaited_once_with({"song": song}, 180)
            lookup.side_effect = TimeoutError()
            self.assertTrue(self.client.get("/v1", headers=auth).json()["stemScore"])
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
        self.assertFalse(any(isinstance(k, tuple) and k[0] in ("catalog", "score-v1") for k in self.store))

    def test_upload_requires_identity_or_embedded_words(self):
        from catalog import upload_metadata
        self.assertIsNone(upload_metadata(b"ID3", '{"title":"Song"}'))
        self.assertIsNone(upload_metadata(b"ID3", "not json"))
        with patch("mutagen.File", return_value=Mock(tags={"artist":["Band"],"title":["Title"]})):
            self.assertEqual(upload_metadata(b"", None)["song"], {"artist":"Band","title":"Title"})
        with patch("mutagen.File", return_value=Mock(tags={"lyrics":["First line\nSecond line"]})):
            self.assertEqual(upload_metadata(b"", None)["embedded"]["source"], "Embedded")

    def submit(self, device=1, audio=b"ID3" + bytes(4096)):
        return self.client.post("/v1", headers={"X-Install": f"{device:032x}"},
                                files={"audio": ("audio", audio)})

    @patch("gateway.recording", new_callable=AsyncMock)
    def test_failed_job_registration_releases_partial_state(self, lookup):
        lookup.return_value = ({"duration": 319}, b"ID3" + bytes(4096))
        self.store["testing_without_daily_limits"] = True
        put = self.backend.put.aio.side_effect
        for failure in ("job", "busy", "ack"):
            with self.subTest(failure=failure):
                def fail_write(key, value):
                    field = key[0] if isinstance(key, tuple) else key
                    if field == failure:
                        raise OSError("write failed")
                    put(key, value)
                    if failure == "ack" and key == "busy":
                        raise OSError("write response lost")

                self.backend.put.aio.side_effect = fail_write
                self.call.cancel.aio.reset_mock()
                with self.assertRaises(OSError):
                    self.client.post("/v1/catalog", headers={"X-Install": "a"*32},
                                     json={"artist": "Lumen", "title": "Гореть", "duration": 319})
                self.call.cancel.aio.assert_awaited_once_with(terminate_containers=True)
                self.assertEqual(self.store, {"testing_without_daily_limits": True})

    @patch("gateway.recording", new_callable=AsyncMock)
    def test_cancelled_registration_releases_worker_and_partial_state(self, lookup):
        lookup.return_value = ({"duration": 319}, b"ID3" + bytes(4096))
        self.store["testing_without_daily_limits"] = True
        put = self.backend.put.aio.side_effect

        async def submit(stage):
            async with AsyncClient(transport=ASGITransport(app=self.client.app),
                                   base_url="http://test") as client:
                if stage == "catalog":
                    return await client.post("/v1/catalog", headers={"X-Install": "a"*32},
                                             json={"artist": "Artist", "title": "Track", "duration": 319})
                return await client.post("/v1", headers={"X-Install": "a"*32},
                                         files={"audio": ("audio", b"ID3" + bytes(4096))})

        for stage in ("catalog", "job", "busy"):
            with self.subTest(stage=stage):
                async def cancel_after_write(key, value):
                    put(key, value)
                    if (key[0] if isinstance(key, tuple) else key) == stage:
                        asyncio.current_task().cancel()
                        await asyncio.sleep(0)

                self.backend.put.aio.side_effect = cancel_after_write
                self.call.cancel.aio.reset_mock()
                with self.assertRaises(asyncio.CancelledError):
                    asyncio.run(submit(stage))
                self.call.cancel.aio.assert_awaited_once_with(terminate_containers=True)
                self.assertEqual(self.store, {"testing_without_daily_limits": True})

    def test_sleeping_phone_does_not_block_or_cancel_next_job(self):
        auth = {"X-Job": self.submit().json()["job"]}
        with patch.object(self.call.get, "aio", AsyncMock(return_value="receipt")):
            self.call.object_id = "second"
            self.assertEqual(self.submit(2).status_code, 202)
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
            self.call.cancel.aio.assert_not_awaited()
            self.assertEqual(self.store["busy"][0], "second")

    @patch("gateway.recording", new_callable=AsyncMock)
    def test_catalog_cache_and_quotas(self, lookup):
        source = {"name": "LiveMuz", "credit": "Artist", "url": "https://livemuz.com/song/test/"}
        lyrics = {"source": "LRCLIB", "lines": [{"start": 1, "text": "First line"}, {"start": 7, "text": "Next"}]}
        lookup.return_value = ({"duration": 319, "contentSource": source, "catalogLyrics": lyrics}, b"ID3" + bytes(4096))
        song = {"artist": "Lumen", "title": "Гореть", "duration": 319}
        def search(device, **changes):
            return self.client.post("/v1/catalog", headers={"X-Install": f"{device:032x}"},
                                    json={**song, **changes})
        self.assertEqual(search(1, url="file:///private").status_code, 400)
        self.assertEqual(self.client.post("/v1/catalog", json=song, headers={
            "X-Install": "a"*32, "Cache-Control": "only-if-cached"}).status_code, 504)
        lookup.assert_not_awaited()
        ticket = search(1)
        self.assertEqual(ticket.status_code, 202)
        self.assertEqual(search(2).status_code, 503)
        self.call.get.aio.side_effect = [TimeoutError(), "receipt", TimeoutError()]
        auth = {"X-Job": ticket.json()["job"]}
        scores = score_queue(gzip.compress(b'{"duration":319,"stemScore":{"notes":[{}]}}'))
        with patch("gateway.modal.Queue.from_name", return_value=scores):
            self.assertEqual(self.client.get("/v1", headers=auth).status_code, 202)
            first = self.client.get("/v1", headers=auth)
            self.assertEqual(first.json()["contentSource"], source)
            self.assertEqual(first.json()["lyricsSource"], "LRCLIB")
            self.assertEqual([w["start"] for w in first.json()["lyricWords"]], [1, 2, 7])
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
        other = search(2, album="Studio", duration=319.2)
        self.assertEqual(other.headers["X-Score-Cache"], "audio-hit")
        self.assertEqual(other.json(), first.json())
        self.assertEqual(search(2, album="Studio", duration=319.2).headers["X-Score-Cache"], "hit")
        self.assertEqual(self.submit(3).status_code, 202)
        hit = search(2, artist="  LUMEN  ")
        self.assertEqual(hit.headers["X-Score-Cache"], "hit")
        self.assertEqual(hit.json(), first.json())
        self.assertEqual(search(2, album="Live").status_code, 503)
        self.assertEqual(search(2, duration=310).status_code, 503)
        self.assertEqual(lookup.await_count, 2)
        self.assertEqual(self.worker.spawn.aio.await_count, 2)

    def test_busy_cancel_and_limits(self):
        for i in range(TOTAL):
            device = i // PER_INSTALL + 1
            result = self.submit(device)
            self.assertEqual(result.status_code, 202)
            self.assertEqual(self.submit(device).status_code, 503)
            auth = {"X-Job": result.json()["job"]}
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
            self.assertEqual(self.client.get("/v1", headers=auth).status_code, 404)
            if i == PER_INSTALL - 1:
                self.assertEqual(self.submit(device).status_code, 429)
        self.assertEqual(self.submit(99).status_code, 429)
        self.assertEqual(self.worker.spawn.aio.await_count, TOTAL)
        self.assertEqual(self.call.cancel.aio.await_count, TOTAL)

    def test_rollover_both_limits_and_billing_reset(self):
        from datetime import date
        def use(device):
            result = self.submit(device)
            self.assertEqual(result.status_code, 202)
            auth = {"X-Job": result.json()["job"]}
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)

        self.assertEqual((TOTAL, PER_INSTALL), (30, 6))
        for device in range(5):
            response = self.client.get("/v1", headers={"X-Install": f"{device:032x}"})
            self.assertEqual(response.status_code, 200)
        self.clock.return_value = date(2027, 1, 6)
        for device in range(5):
            for _ in range(6 * PER_INSTALL):
                use(device)
            self.assertEqual(self.submit(device).status_code, 429)
        self.assertEqual(self.submit(99).status_code, 429)
        self.clock.return_value = date(2027, 1, 31)
        for _ in range(PER_INSTALL):
            use(77)
        self.assertEqual(self.submit(77).status_code, 429)
        self.clock.return_value = date(2027, 2, 1)
        for device in range(5):
            for _ in range(PER_INSTALL):
                use(device)
            self.assertEqual(self.submit(device).status_code, 429)
        self.assertEqual(self.submit(99).status_code, 429)

    def test_monthly_gpu_budget_settles_and_resets(self):
        from datetime import date
        from gateway import GPU_MONTH_SECONDS, GPU_TIMEOUT, STARTUP_ALLOWANCE
        key = ("2027-01", "gpu-seconds")
        self.store[key] = (GPU_MONTH_SECONDS, "last")
        self.assertEqual(self.submit().status_code, 429)
        self.worker.spawn.aio.assert_not_awaited()
        self.store[key] = (GPU_MONTH_SECONDS - 60, "last")
        self.store["elapsed", "last"] = 20
        self.assertEqual(self.submit().status_code, 202)
        self.assertEqual(self.store[key][0], GPU_MONTH_SECONDS - 60 + 20 + STARTUP_ALLOWANCE)
        self.store.pop("busy")
        self.assertEqual(self.submit(2).status_code, 429)
        self.clock.return_value = date(2027, 2, 1)
        self.assertEqual(self.submit(2).status_code, 202)
        self.assertEqual(self.store["2027-02", "gpu-seconds"][0], GPU_TIMEOUT + STARTUP_ALLOWANCE)

    def test_existing_balance_on_rate_change(self):
        from datetime import date
        from gateway import allowance
        change = date(2026, 12, 21)
        self.assertEqual(allowance(17, change, TOTAL, 15), 4 * 15 + TOTAL)
        self.assertEqual(allowance(19, change, PER_INSTALL, 3), 2 * 3 + PER_INSTALL)
        self.assertEqual(allowance(22, date(2026, 12, 23), PER_INSTALL, 3), 2 * PER_INSTALL)

    def test_migration_keeps_old_slots_and_partial_balance(self):
        from datetime import date
        self.clock.return_value = date(2026, 12, 17)
        self.store[("2026-12", "start")] = 17
        day = "2026-12-17"
        key = hashlib.sha256((day + f"{1:032x}").encode()).hexdigest()
        for i in range(7):
            self.store[day, i] = True
        for i in range(2):
            self.store[day, key, i] = True
        result = self.submit()
        self.assertEqual(result.status_code, 202)
        self.assertIn((day, 7), self.store)
        self.client.delete("/v1", headers={"X-Job": result.json()["job"]})
        self.assertEqual(self.submit().status_code, 429)
        self.clock.return_value = date(2026, 12, 18)
        self.assertEqual(self.submit().status_code, 202)
        self.assertIn((day, 8), self.store)

    def test_testing_switch_ignores_both_limits_but_preserves_busy_and_usage(self):
        self.store[("2027-01-01", TOTAL - 1)] = True
        before = self.store.copy()
        self.store["testing_without_daily_limits"] = True
        for _ in range(TOTAL + 1):
            result = self.submit()
            self.assertEqual(result.status_code, 202)
            self.assertEqual(self.submit().status_code, 503)
            auth = {"X-Job": result.json()["job"]}
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
        del self.store["testing_without_daily_limits"]
        self.assertEqual(self.store, before)
        self.assertEqual(self.submit().status_code, 429)

    def test_invalid_input_does_not_spend_quota(self):
        self.assertEqual(self.submit(audio=b"ID3").status_code, 422)
        self.assertEqual(self.submit(audio=bytes(8192)).status_code, 415)
        self.assertEqual(self.client.get("/v1").status_code, 400)
        self.assertFalse(self.store)
        self.worker.spawn.aio.assert_not_awaited()

    def test_parts(self):
        audio = b"ID3" + bytes(PART)
        headers = {"X-Install": "a"*32, "X-Size": str(len(audio)),
                   "X-SHA256": hashlib.sha256(audio).hexdigest()}
        with self.client as c:
            tickets = {}
            def begin():
                data = c.get("/v1", headers=headers).json()
                tickets[data["upload"]] = data["job"]
                return {"X-Install": headers["X-Install"],
                        "X-Upload": data["upload"]}

            def put(n, data):
                return c.put("/v1/part", headers={**h, "X-Index": str(n)}, content=data).status_code

            h = begin()
            self.assertEqual(put(1, b"bad"), 204)
            self.assertEqual(put(0, audio[:PART]), 204)
            self.assertEqual(c.post("/v1", headers=h).status_code, 422)
            h = begin()
            self.assertEqual(c.delete("/v1/part", headers=h).status_code, 204)
            self.assertEqual(put(1, b"bad"), 410)
            h = begin()
            self.assertEqual(put(2, b"x"), 413)
            self.assertEqual(put(1, audio[PART:]), 204)
            self.assertEqual(c.get("/v1/part", headers={**h, "X-Index": "1"}).status_code, 204)
            self.assertEqual(c.get("/v1/part", headers={**h, "X-Index": "0"}).status_code, 404)
            self.assertEqual(put(1, audio[PART:]), 204)
            self.assertEqual(c.post("/v1", headers=h).status_code, 409)
            self.worker.spawn.aio.assert_not_awaited()
            encoded = {**h, "X-Index": "0", "X-Part-Encoding": "base64"}
            data = base64.b64encode(audio[:PART])
            self.assertEqual(c.put("/v1/part", headers=encoded, content=b"!"*len(data)).status_code, 400)
            self.assertEqual(c.put("/v1/part", headers=encoded, content=data).status_code, 204)
            start = c.post("/v1", headers=h)
            self.assertEqual(start.status_code, 202)
            self.assertEqual(start.json()["job"], tickets[h["X-Upload"]])
            self.worker.spawn.aio.assert_awaited_once_with(audio, ANY)

    def test_cancel_during_long_poll(self):
        with self.client as client, patch("gateway.modal.Queue.from_name") as queue:
            for progress in ("1", "0"):
                with self.subTest(progress=progress):
                    auth = {"X-Job": self.submit().json()["job"]}
                    deleted = []

                    async def wait(**kwargs):
                        response = await asyncio.to_thread(client.delete, "/v1", headers=auth)
                        deleted.append(response.status_code)
                        if progress == "0":
                            raise TimeoutError()
                        return 70

                    queue.return_value.get.aio = wait
                    self.call.get.aio = wait
                    poll = client.get("/v1", headers={**auth, "X-Wait": "20", "X-Progress": progress})
                    self.assertEqual(deleted, [204])
                    self.assertEqual(poll.status_code, 404)
                    self.assertNotIn("X-Progress", poll.headers)

    def test_bass_requires_four_string_support(self):
        auth = {"X-Job": self.submit().json()["job"]}
        self.call.get.aio = AsyncMock(return_value="receipt")
        data = gzip.compress(b'{"stemScore":{"tracks":[{"instrument":"bass"},{"instrument":"drums"}]}}')
        with patch("gateway.modal.Queue.from_name", return_value=score_queue(data)):
            old = self.client.get("/v1", headers=auth)
            self.assertEqual(old.json()["stemScore"]["tracks"], [{"instrument":"drums"}])
        with patch("gateway.modal.Queue.from_name", return_value=score_queue(data)):
            new = self.client.get("/v1", headers={**auth, "X-Bass-Tab":"1"})
            self.assertEqual(new.json()["stemScore"]["tracks"][0]["instrument"], "bass")

    def test_ready_score_without_final_progress(self):
        auth = {"X-Job": self.submit().json()["job"]}
        self.call.get.aio = AsyncMock(return_value="receipt")
        progress = Mock()
        progress.get.aio = AsyncMock(side_effect=Empty())
        scores = score_queue(gzip.compress(b'{"tempo":67}'))
        with patch("gateway.modal.Queue.from_name", side_effect=[progress, scores]):
            poll = self.client.get("/v1", headers={**auth, "X-Wait": "20", "X-Progress": "1"})
            self.assertEqual(poll.status_code, 200)
            self.assertEqual(poll.json(), {"tempo": 67})
            progress.get.aio.assert_awaited_once()

    def test_score_survives_replay_when_queue_writes_are_unavailable(self):
        self.call.get.aio = AsyncMock(return_value="receipt")
        auth = {"X-Job": self.submit().json()["job"]}
        scores = score_queue(gzip.compress(b'{"tempo":67}'))
        with patch("gateway.modal.Queue.from_name", return_value=scores):
            for _ in range(2):
                self.assertEqual(self.client.get("/v1", headers=auth).json(), {"tempo": 67})
            scores.get.aio.assert_not_awaited()
            scores.put.aio.assert_not_awaited()
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
            scores.get.aio.assert_awaited_once_with(partition="receipt", block=False)
            self.assertEqual(self.client.get("/v1", headers=auth).status_code, 404)
            self.worker.spawn.aio.assert_awaited_once()

    def test_missing_receipt_does_not_consume_another_score(self):
        self.call.get.aio = AsyncMock(return_value="expired")
        auth = {"X-Job": self.submit().json()["job"]}
        scores = score_queue(gzip.compress(b'{"tempo":67}'))
        with patch("gateway.modal.Queue.from_name", return_value=scores):
            self.assertEqual(self.client.get("/v1", headers=auth).status_code, 410)
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
            scores.get.aio.assert_awaited_once_with(partition="expired", block=False)

    def test_result_is_private_and_retrievable_until_ack(self):
        self.call.get.aio.side_effect = [TimeoutError(), "receipt"]
        auth = {"X-Job": self.submit().json()["job"]}
        with patch("gateway.modal.Queue.from_name") as progress:
            progress.return_value.get.aio = AsyncMock(return_value=70)
            step = self.client.get("/v1", headers={**auth, "X-Wait":"20", "X-Progress":"1"})
            self.assertEqual(step.status_code, 202)
            self.assertEqual(step.headers["X-Progress"], "70")
        self.assertEqual(self.client.get("/v1", headers={"X-Job":"0"*64}).status_code, 404)
        self.assertEqual(self.client.get("/v1", headers={**auth,"X-Wait":"20"}).status_code, 202)
        self.call.get.aio.assert_awaited_once_with(timeout=20)
        scores = score_queue(gzip.compress(b'{"tempo":67}'))
        with patch("gateway.modal.Queue.from_name", return_value=scores):
            self.assertEqual(self.client.get("/v1", headers=auth).json(), {"tempo":67})
            for encoding, expected in [("gzip;q=0", None), ("br, GZIP;q=0.5", "gzip"),
                                       ("gzip; q=0.000", None), ("notgzip", None),
                                       ("identity", None), ("gzip", "gzip")]:
                with self.subTest(encoding=encoding):
                    result = self.client.get("/v1", headers={**auth, "Accept-Encoding": encoding})
                    self.assertEqual(result.headers.get("content-encoding"), expected)
                    self.assertEqual(result.json(), {"tempo": 67})
            self.assertEqual(self.client.get("/v1", headers=auth).json(), {"tempo":67})
            self.assertEqual(self.client.delete("/v1", headers=auth).status_code, 204)
            self.call.cancel.aio.assert_not_awaited()
        self.assertEqual(self.client.get("/v1", headers=auth).status_code, 404)


class CatalogTimingTest(unittest.TestCase):
    def test_plain_text_uses_vocal_grid_when_available(self):
        from catalog import lyric_words
        lines = {"lines": [{"text": "First"}, {"text": "Second"}]}
        vocal = {"trackName": "Вокал", "beatUnit": 4, "grid": [{"beats": [2, 3, 4]}],
                 "notes": [{"tick": 0}, {"tick": 24}]}
        result = lyric_words(lines, {"duration": 5, "stemScore": {"tracks": [vocal]}})
        self.assertEqual([word["start"] for word in result], [2, 3])
        self.assertTrue(all(w["timingEstimated"] and w["lineStart"] for w in result))
