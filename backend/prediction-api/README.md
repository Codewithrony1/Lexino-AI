# Lexino Prediction API

The UI calls /prediction/submit on Next.js, which forwards JSON to /api/predict on this service. The forms are public. Kundali uses Swiss Ephemeris. Other categories remain labeled previews. Chat supports optional Groq interpretation. The service requires no database or user sign-in.

## Local
From backend/prediction-api create a Python 3.11 environment, activate it, then run:

    pip install -r requirements.txt
    python prepare_ephemeris.py
    python setup_keys.py  # once only, from the repository checkout
    python -m unittest
    uvicorn main:app --port 8011

From website run npm run dev. Visit /prediction. The development fallback API is http://127.0.0.1:8011.

## Render
1. Push backend/prediction-api and website/app/prediction to the connected repository.
2. Create a Blueprint in Render with Blueprint Path backend/prediction-api/render.yaml. Review the free service and deploy. Alternatively create a Python web service with root backend/prediction-api, build command `pip install -r requirements.txt && python prepare_ephemeris.py` and start command uvicorn main:app --host 0.0.0.0 --port $PORT.
3. Set ALLOWED_ORIGINS to the comma-separated site origins for direct browser clients. Do not include paths. Check GET /health.
4. Set PREDICTION_API_URL=https://YOUR-SERVICE.onrender.com in website/.env.local or the Vercel project environment. Restart or redeploy the website. Use server-only settings. Set PREDICTION_PUBLIC_JWK and PREDICTION_SERVICE_TOKEN in Vercel from website/.env.local. Set PREDICTION_PRIVATE_JWK and the matching PREDICTION_SERVICE_TOKEN in Render from backend/prediction-api/.env. Paste raw values without surrounding quotes. Never commit these files. Use separate key sets for production and development.
5. Visit /prediction and submit fictional data. A sleeping service may need a retry.

## Kundali
Use Python 3.11.14 on Render. For an existing manual service set PYTHON_VERSION explicitly.
The encrypted data object accepts name, dob (YYYY-MM-DD), birth_time (local HH:MM), lat (north positive), lon (east positive), optional timezone (IANA, default Asia/Kolkata) and category (default kundali). Supply coordinates for the actual birthplace. Ambiguous or missing local times and unavailable Placidus houses are rejected. Planet degrees are absolute Lahiri longitudes in [0,360). The API retains the encrypted category/result envelope.

Build with EPHE_PATH=ephe (relative to the backend directory) and use the same setting at runtime. The preparation script verifies pinned planetary and lunar data. Startup and /health check all three hashes (sepl_18, semo_18 and sepl_12 for the 1800 UTC boundary) and perform Lahiri Sun and Moon calculations offline.

Before activating a public service review Swiss Ephemeris and PySwissEph licensing.
https://www.astro.com/swisseph/swephprg.htm
https://pypi.org/project/pyswisseph/

## Transport
Use HTTPS in production. GET /prediction/submit provides the public key. POST /prediction/submit accepts compact JWE (application/jose) only. The browser uses RSA-OAEP-256 with A256GCM and a fresh response key. The backend accepts authenticated requests within a three-minute clock window. This window limits freshness but does not prevent every replay. The Next.js rate limit is per process. Keep request and response logging disabled. URLs, timing, sizes and public keys are not secret. The Python process needs plaintext to calculate results.

## Predict LAIs chat
Configure GROQ_API_KEY and GROQ_MODEL on FastAPI for primary generation (legacy PREDICTION_MODEL is accepted). Configure GEMINI_API_KEY and GEMINI_MODEL for fallback. Set explicit model IDs supporting JSON output. Use separate development and production credentials. The encrypted chat payload contains category "chat" and up to eight messages. The service resolves city names locally with GeoNames data (https://www.geonames.org/). It sends selected question text and derived chart labels to the configured providers. Separate date, time and recognized city replies are excluded. Free text can contain personal information. Without a working provider the chat returns chart details only.

## Opt-in Prediction memory

The existing encrypted /prediction/submit proxy forwards category memory only with
a verified account binding. Next.js verifies Firebase and derives an opaque owner
from the service token. Rotating that token requires migrating owner identifiers.
Keep the backend bearer token private. Use a separate 32-byte random base64
PREDICTION_STORAGE_KEY in each environment and retain it securely for decryption.
Use a restricted TLS PostgreSQL PREDICTION_DATABASE_URL after applying memory.sql
once. Only this table needs SELECT, INSERT, UPDATE and DELETE access. For local
development only set PREDICTION_LOCAL_DB=.prediction.sqlite instead. The localhost
preview uses a browser-specific HTTP-only cookie, separate from Firebase accounts.
Saved chats and chart details are encrypted together. Deleting a chat also deletes
the shared profile if that chat last supplied it. Other saved chats retain their
own snapshot until individually deleted. Temporary conversations skip memory.
