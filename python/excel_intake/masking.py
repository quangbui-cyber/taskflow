import hashlib
import re


PATTERNS = (
    ("PERSONAL_EMAIL", re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I)),
    ("BANK_ACCOUNT", re.compile(r"\b\d{9,20}\b")),
    ("PHONE", re.compile(r"\b(?:\+?84|0)\d{9,10}\b")),
    ("PERSONAL_ID", re.compile(r"\b\d{8,12}\b")),
)


def mask_value(value, snapshot_hash, locator):
    if not isinstance(value, str):
        return value, []
    masked = value
    tokens = []
    locator_key = f"{locator.get('sheet', locator.get('blockId', ''))}:{locator.get('cellRange', locator.get('charStart', ''))}"
    for token_type, pattern in PATTERNS:
        def replace(match):
            digest = hashlib.sha256(
                f"{snapshot_hash}:{locator_key}:{token_type}:{match.start()}".encode("utf-8")
            ).hexdigest()[:12].upper()
            token = f"[[{token_type}:{digest}]]"
            tokens.append({"token": token, "type": token_type, "locator": locator})
            return token
        masked = pattern.sub(replace, masked)
    return masked, tokens
