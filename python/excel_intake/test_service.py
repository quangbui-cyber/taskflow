import hashlib
import hmac
import json
import time
import unittest

from fastapi.testclient import TestClient

import service


class ServiceTests(unittest.TestCase):
    def setUp(self):
        service.NONCES.clear()
        service.SIGNING_SECRET = "test-secret"
        self.client = TestClient(service.app, raise_server_exceptions=False)

    def signed_headers(self, body, timestamp=None, nonce="nonce-1", secret="test-secret"):
        timestamp = str(timestamp or int(time.time()))
        body_hash = hashlib.sha256(body).hexdigest()
        signature = hmac.new(secret.encode(), f"{timestamp}.{nonce}.{body_hash}".encode(), hashlib.sha256).hexdigest()
        return {
            "x-intake-timestamp": timestamp,
            "x-intake-nonce": nonce,
            "x-intake-body-sha256": body_hash,
            "x-intake-signature": signature,
            "content-type": "application/json",
        }

    def test_health_and_signed_extraction(self):
        self.assertEqual(self.client.get("/health").json(), {"status": "ok"})
        body = json.dumps({"sourceKind": "TEXT", "text": "Ten\tSo luong\nSan khau\t2"}, separators=(",", ":")).encode()
        response = self.client.post("/v1/extract", content=body, headers=self.signed_headers(body))
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["snapshot"]["version"], "phase15-intake-v2")
        expected_hash = hashlib.sha256(service.canonical_json(payload["snapshot"]).encode()).hexdigest()
        self.assertEqual(payload["snapshotHash"], expected_hash)

    def test_rejects_stale_replay_wrong_hash_and_signature(self):
        body = b'{"sourceKind":"TEXT","text":"hello"}'
        stale = self.client.post("/v1/extract", content=body, headers=self.signed_headers(body, int(time.time()) - 301, "stale"))
        self.assertEqual(stale.status_code, 401)
        headers = self.signed_headers(body, nonce="replay")
        self.assertEqual(self.client.post("/v1/extract", content=body, headers=headers).status_code, 200)
        self.assertEqual(self.client.post("/v1/extract", content=body, headers=headers).status_code, 409)
        wrong_hash = self.signed_headers(body, nonce="wrong-hash")
        wrong_hash["x-intake-body-sha256"] = "0" * 64
        self.assertEqual(self.client.post("/v1/extract", content=body, headers=wrong_hash).status_code, 401)
        wrong_signature = self.signed_headers(body, nonce="wrong-signature", secret="other-secret")
        self.assertEqual(self.client.post("/v1/extract", content=body, headers=wrong_signature).status_code, 401)

    def test_rejects_oversized_source_without_echoing_content(self):
        body = json.dumps({"sourceKind": "TEXT", "text": "SECRET_SENTINEL" + "x" * (4 * 1024 * 1024)}).encode()
        response = self.client.post("/v1/extract", content=body, headers=self.signed_headers(body, nonce="large"))
        self.assertEqual(response.status_code, 413)
        self.assertNotIn("SECRET_SENTINEL", response.text)
        self.assertNotIn("traceback", response.text.lower())


if __name__ == "__main__":
    unittest.main()
