import hashlib
import hmac
import json
import time
import unittest

import service
from extractor import SourceLimitExceeded


class ServiceTests(unittest.TestCase):
    def setUp(self):
        service.NONCES.clear()
        service.SIGNING_SECRET = "test-secret"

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
        routes = {(route.path, next(iter(route.methods))) for route in service.app.routes if getattr(route, "methods", None)}
        self.assertIn(("/health", "GET"), routes)
        self.assertIn(("/v1/extract", "POST"), routes)
        body = json.dumps({"sourceKind": "TEXT", "text": "Ten\tSo luong\nSan khau\t2"}, separators=(",", ":")).encode()
        self.assertIsNone(service.verify_signature(body, self.signed_headers(body)))
        payload = service.build_response(json.loads(body))
        self.assertEqual(payload["snapshot"]["version"], "phase15-intake-v2")
        expected_hash = hashlib.sha256(service.canonical_json(payload["snapshot"]).encode()).hexdigest()
        self.assertEqual(payload["snapshotHash"], expected_hash)

    def test_rejects_stale_replay_wrong_hash_and_signature(self):
        body = b'{"sourceKind":"TEXT","text":"hello"}'
        stale = service.verify_signature(body, self.signed_headers(body, int(time.time()) - 301, "stale"))
        self.assertEqual(stale, "INVALID_SIGNATURE")
        headers = self.signed_headers(body, nonce="replay")
        self.assertIsNone(service.verify_signature(body, headers))
        self.assertEqual(service.verify_signature(body, headers), "NONCE_REPLAY")
        wrong_hash = self.signed_headers(body, nonce="wrong-hash")
        wrong_hash["x-intake-body-sha256"] = "0" * 64
        self.assertEqual(service.verify_signature(body, wrong_hash), "INVALID_SIGNATURE")
        wrong_signature = self.signed_headers(body, nonce="wrong-signature", secret="other-secret")
        self.assertEqual(service.verify_signature(body, wrong_signature), "INVALID_SIGNATURE")

    def test_rejects_oversized_source_without_echoing_content(self):
        body = json.dumps({"sourceKind": "TEXT", "text": "SECRET_SENTINEL" + "x" * (4 * 1024 * 1024)}).encode()
        with self.assertRaises(SourceLimitExceeded):
            service.perform_extraction(json.loads(body))
        rendered = service.error_response("SOURCE_LIMIT_EXCEEDED", 413).body.decode("utf-8")
        self.assertNotIn("SECRET_SENTINEL", rendered)
        self.assertNotIn("traceback", rendered.lower())


if __name__ == "__main__":
    unittest.main()
import asyncio
