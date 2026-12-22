"""Run once locally. Never print keys or overwrite an existing installation."""
import secrets
from pathlib import Path
from jwcrypto import jwk

root = Path(__file__).resolve().parent
web = root.parents[1] / "website" / ".env.local"
api = root / ".env"
if api.exists() or (web.exists() and "PREDICTION_SERVICE_TOKEN=" in web.read_text(encoding="utf-8")):
    raise SystemExit("Existing configuration found. No changes made.")

key = jwk.JWK.generate(kty="RSA", size=3072)
token = secrets.token_urlsafe(48)
with api.open("x", encoding="utf-8") as f:
    f.write(f"PREDICTION_PRIVATE_JWK='{key.export_private()}'\nPREDICTION_SERVICE_TOKEN={token}\n")
with web.open("a", encoding="utf-8") as f:
    f.write(f"\nPREDICTION_PUBLIC_JWK='{key.export_public()}'\nPREDICTION_SERVICE_TOKEN={token}\n")
