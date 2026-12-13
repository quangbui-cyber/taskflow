import hashlib
import hmac
import json
import os
import sqlite3
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Protocol

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from extractor import SourceLimitExceeded, canonical_json, extract_text, extract_xlsx_bytes


SIGNING_SECRET = os.environ.get("EXCEL_INTAKE_EXTRACTOR_SECRET", "")
SIGNATURE_WINDOW_SECONDS = 300
MAX_HTTP_BODY_BYTES = 6 * 1024 * 1024


class ReplayStore(Protocol):
    def claim(self, nonce: str, now: int, ttl_seconds: int) -> bool: ...
    def close(self) -> None: ...


class FileReplayStore:
    def __init__(self, path: str):
        if not path:
            raise RuntimeError("EXCEL_INTAKE_REPLAY_STORE file path is required")
        self.path = str(Path(path).resolve())
        connection = sqlite3.connect(self.path, timeout=10)
        try:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute(
                "CREATE TABLE IF NOT EXISTS intake_nonce (nonce TEXT PRIMARY KEY, seen_at INTEGER NOT NULL)"
            )
            connection.commit()
        finally:
            connection.close()

    def claim(self, nonce: str, now: int, ttl_seconds: int) -> bool:
        connection = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        try:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("DELETE FROM intake_nonce WHERE seen_at < ?", (now - ttl_seconds,))
            connection.execute("INSERT INTO intake_nonce (nonce, seen_at) VALUES (?, ?)", (nonce, now))
            connection.execute("COMMIT")
            return True
        except sqlite3.IntegrityError:
            connection.execute("ROLLBACK")
            return False
        finally:
            connection.close()

    def close(self):
        return None


class RedisReplayStore:
    def __init__(self, url: str):
        if not url:
            raise RuntimeError("EXCEL_INTAKE_REPLAY_STORE redis URL is required")
        try:
            import redis
        except ImportError as error:
            raise RuntimeError("redis package is required for redis replay store") from error
        self.client = redis.from_url(url, decode_responses=True)

    def claim(self, nonce: str, now: int, ttl_seconds: int) -> bool:
        return bool(self.client.set(f"excel-intake:nonce:{nonce}", str(now), nx=True, ex=ttl_seconds))

    def close(self):
        self.client.close()


def build_replay_store(value=None):
    setting = value if value is not None else os.environ.get("EXCEL_INTAKE_REPLAY_STORE", "")
    if setting.startswith("file:"):
        return FileReplayStore(setting.removeprefix("file:"))
    if setting.startswith("redis:") or setting.startswith("rediss:"):
        return RedisReplayStore(setting)
    raise RuntimeError("EXCEL_INTAKE_REPLAY_STORE must use file:<path> or redis:<url>")


@asynccontextmanager
async def lifespan(application):
    store = build_replay_store()
    application.state.replay_store = store
    try:
        yield
    finally:
        store.close()


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


def error_response(code, status):
    return JSONResponse({"error": {"code": code}}, status_code=status)


def verify_signature(body, headers, now=None, replay_store=None):
    now = int(now or time.time())
    try:
        timestamp = int(headers.get("x-intake-timestamp", ""))
    except ValueError:
        return "INVALID_SIGNATURE"
    nonce = headers.get("x-intake-nonce", "")
    declared_hash = headers.get("x-intake-body-sha256", "")
    signature = headers.get("x-intake-signature", "")
    if not SIGNING_SECRET or not nonce or abs(now - timestamp) > SIGNATURE_WINDOW_SECONDS:
        return "INVALID_SIGNATURE"
    actual_hash = hashlib.sha256(body).hexdigest()
    if not hmac.compare_digest(declared_hash, actual_hash):
        return "INVALID_SIGNATURE"
    expected = hmac.new(
        SIGNING_SECRET.encode("utf-8"),
        f"{timestamp}.{nonce}.{actual_hash}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(signature, expected):
        return "INVALID_SIGNATURE"
    store = replay_store or getattr(app.state, "replay_store", None)
    if store is None:
        raise RuntimeError("Replay store is not initialized")
    return None if store.claim(nonce, now, SIGNATURE_WINDOW_SECONDS) else "NONCE_REPLAY"


def perform_extraction(payload):
    if payload.get("sourceKind") == "TEXT" and isinstance(payload.get("text"), str):
        return extract_text(payload["text"])
    if payload.get("sourceKind") == "XLSX" and isinstance(payload.get("sourceBase64"), str):
        import base64
        try:
            source = base64.b64decode(payload["sourceBase64"], validate=True)
        except ValueError as error:
            raise ValueError("invalid source") from error
        return extract_xlsx_bytes(source, payload.get("filename", "source.xlsx"))
    raise ValueError("invalid source")


def build_response(payload):
    snapshot = perform_extraction(payload)
    encoded = canonical_json(snapshot).encode("utf-8")
    return {"snapshot": snapshot, "snapshotHash": hashlib.sha256(encoded).hexdigest()}


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/v1/extract")
async def extract(request: Request):
    body = await request.body()
    if len(body) > MAX_HTTP_BODY_BYTES:
        return error_response("SOURCE_LIMIT_EXCEEDED", 413)
    signature_error = verify_signature(body, request.headers)
    if signature_error:
        return error_response(signature_error, 409 if signature_error == "NONCE_REPLAY" else 401)
    try:
        payload = json.loads(body)
        return build_response(payload)
    except SourceLimitExceeded:
        return error_response("SOURCE_LIMIT_EXCEEDED", 413)
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError, KeyError):
        return error_response("SOURCE_INVALID", 422)
