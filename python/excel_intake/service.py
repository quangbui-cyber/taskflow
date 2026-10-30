import hashlib
import hmac
import json
import os
import time

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from extractor import SourceLimitExceeded, canonical_json, extract_text, extract_xlsx_bytes


SIGNING_SECRET = os.environ.get("EXCEL_INTAKE_EXTRACTOR_SECRET", "")
SIGNATURE_WINDOW_SECONDS = 300
MAX_HTTP_BODY_BYTES = 6 * 1024 * 1024
NONCES = {}
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


def error_response(code, status):
    return JSONResponse({"error": {"code": code}}, status_code=status)


def prune_nonces(now):
    expired = [nonce for nonce, seen_at in NONCES.items() if now - seen_at > SIGNATURE_WINDOW_SECONDS]
    for nonce in expired:
        NONCES.pop(nonce, None)


def verify_signature(body, headers, now=None):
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
    prune_nonces(now)
    if nonce in NONCES:
        return "NONCE_REPLAY"
    NONCES[nonce] = now
    return None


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
