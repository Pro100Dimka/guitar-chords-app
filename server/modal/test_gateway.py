"""Quota and job tests with no Modal account or GPU."""
import gzip
import unittest
from unittest.mock import AsyncMock, Mock, patch

from fastapi.testclient import TestClient
from gateway import create_api, PER_INSTALL, TOTAL


class GatewayTest(unittest.TestCase):
    def setUp(self):
        self.store = {}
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
        self.worker = Mock()
        self.call = Mock(object_id="test")
        self.worker.spawn.aio = AsyncMock(return_value=self.call)
        self.call.cancel.aio = AsyncMock()
        self.call.get.aio = AsyncMock(side_effect=[TimeoutError(), "receipt"])
        lookup = patch("gateway.modal.FunctionCall.from_id", return_value=self.call)
        lookup.start()
        self.addCleanup(lookup.stop)
        self.client = TestClient(create_api(self.worker, backend))

    def submit(self, device=1, audio=b"ID3" + bytes(4096)):
        return self.client.post("/v1", headers={"X-Install": f"{device:032x}"},
                                files={"audio": ("audio", audio)})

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

    def test_invalid_input_does_not_spend_quota(self):
        self.assertEqual(self.submit(audio=b"ID3").status_code, 422)
        self.assertEqual(self.submit(audio=bytes(8192)).status_code, 415)
        self.assertEqual(self.client.get("/v1").status_code, 400)
        self.assertFalse(self.store)
        self.worker.spawn.aio.assert_not_awaited()

    def test_result_is_private_and_single_use(self):
        auth = {"X-Job": self.submit().json()["job"]}
        self.assertEqual(self.client.get("/v1", headers={"X-Job":"0"*64}).status_code, 404)
        self.assertEqual(self.client.get("/v1", headers=auth).status_code, 202)
        with patch("gateway.modal.Queue.from_name") as queue:
            queue.return_value.get.aio = AsyncMock(return_value=gzip.compress(b'{"tempo":67}'))
            self.assertEqual(self.client.get("/v1", headers=auth).json(), {"tempo":67})
        self.assertEqual(self.client.get("/v1", headers=auth).status_code, 404)
