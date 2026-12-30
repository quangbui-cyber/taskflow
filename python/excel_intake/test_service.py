import hashlib
import hmac
import json
import os
import tempfile
import time
import unittest

import service
from extractor import SourceLimitExceeded


class ServiceTests(unittest.TestCase):
    def setUp(self):
        service.SIGNING_SECRET = "test-secret"
        self.tempdir = tempfile.TemporaryDirectory(dir=os.getcwd())
        self.store_path = os.path.join(self.tempdir.name, "nonce.sqlite3")
        self.store = service.FileReplayStore(self.store_path)

    def tearDown(self):
        self.store.close()
        self.tempdir.cleanup()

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
        self.assertIsNone(service.verify_signature(body, self.signed_headers(body), replay_store=self.store))
        payload = service.build_response(json.loads(body))
        self.assertEqual(payload["snapshot"]["version"], "phase15-intake-v2")
        expected_hash = hashlib.sha256(service.canonical_json(payload["snapshot"]).encode()).hexdigest()
        self.assertEqual(payload["snapshotHash"], expected_hash)

    def test_rejects_stale_replay_wrong_hash_and_signature(self):
        body = b'{"sourceKind":"TEXT","text":"hello"}'
        stale = service.verify_signature(body, self.signed_headers(body, int(time.time()) - 301, "stale"), replay_store=self.store)
        self.assertEqual(stale, "INVALID_SIGNATURE")
        headers = self.signed_headers(body, nonce="replay")
        self.assertIsNone(service.verify_signature(body, headers, replay_store=self.store))
        self.assertEqual(service.verify_signature(body, headers, replay_store=self.store), "NONCE_REPLAY")
        wrong_hash = self.signed_headers(body, nonce="wrong-hash")
        wrong_hash["x-intake-body-sha256"] = "0" * 64
        self.assertEqual(service.verify_signature(body, wrong_hash, replay_store=self.store), "INVALID_SIGNATURE")
        wrong_signature = self.signed_headers(body, nonce="wrong-signature", secret="other-secret")
        self.assertEqual(service.verify_signature(body, wrong_signature, replay_store=self.store), "INVALID_SIGNATURE")

    def test_replay_survives_restart_and_is_shared_across_instances(self):
        body = b'{"sourceKind":"TEXT","text":"hello"}'
        headers = self.signed_headers(body, nonce="durable-replay")
        first = service.FileReplayStore(self.store_path)
        second = service.FileReplayStore(self.store_path)
        self.assertIsNone(service.verify_signature(body, headers, replay_store=first))
        first.close()
        self.assertEqual(service.verify_signature(body, headers, replay_store=second), "NONCE_REPLAY")
        second.close()

    def test_missing_or_unknown_replay_store_fails_closed(self):
        with self.assertRaisesRegex(RuntimeError, "EXCEL_INTAKE_REPLAY_STORE"):
            service.build_replay_store("")
        with self.assertRaisesRegex(RuntimeError, "file:<path> or redis:<url>"):
            service.build_replay_store("memory:")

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
