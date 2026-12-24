"""Run once locally. Never print keys or overwrite an existing installation."""
import os
import secrets
from pathlib import Path
from jwcrypto import jwk

root = Path(__file__).resolve().parent
web = root.parents[1] / "website" / ".env.local"
api = root / ".env"
web_text = web.read_text(encoding="utf-8") if web.exists() else ""
if api.exists() or "PREDICTION_SERVICE_TOKEN=" in web_text or "PREDICTION_PUBLIC_JWK=" in web_text:
    raise SystemExit("Existing configuration found. No changes made.")

key = jwk.JWK.generate(kty="RSA", size=3072)
token = secrets.token_urlsafe(48)
fd = os.open(api, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    f.write(f"PREDICTION_PRIVATE_JWK='{key.export_private()}'\nPREDICTION_SERVICE_TOKEN={token}\n")
with web.open("a", encoding="utf-8") as f:
    f.write(f"\nPREDICTION_PUBLIC_JWK='{key.export_public()}'\nPREDICTION_SERVICE_TOKEN={token}\n")
