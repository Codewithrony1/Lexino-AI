# Lexino Prediction API

The UI calls /prediction/submit on Next.js, which forwards JSON to /api/predict on this service. The forms are public. Use fictional details while the sample calculator is in place. There is no database, AI interpretation or sign-in requirement.

## Local
From backend/prediction-api create a Python 3.11 or 3.12 environment, activate it, then run:

    pip install -r requirements.txt
    python setup_keys.py  # once only, from the repository checkout
    python -m unittest
    uvicorn main:app --port 8011

From website run npm run dev. Visit /prediction. The development fallback API is http://127.0.0.1:8011.

## Render
1. Push backend/prediction-api and website/app/prediction to the connected repository.
2. Create a Blueprint in Render with Blueprint Path backend/prediction-api/render.yaml. Review the free service and deploy. Alternatively create a Python web service with root backend/prediction-api, build command pip install -r requirements.txt and start command uvicorn main:app --host 0.0.0.0 --port $PORT.
3. Set ALLOWED_ORIGINS to the comma-separated site origins for direct browser clients. Do not include paths. Check GET /health.
4. Set PREDICTION_API_URL=https://YOUR-SERVICE.onrender.com in website/.env.local or the Vercel project environment. Restart or redeploy the website. Use server-only settings. Set PREDICTION_PUBLIC_JWK and PREDICTION_SERVICE_TOKEN in Vercel from website/.env.local. Set PREDICTION_PRIVATE_JWK and the matching PREDICTION_SERVICE_TOKEN in Render from backend/prediction-api/.env. Paste raw values without surrounding quotes. Never commit these files. Use separate key sets for production and development.
5. Visit /prediction and submit fictional data. A sleeping service may need a retry.

## Engine contract
Replace jyotish/calculator.py calculate_prediction(data). Input keys are name, dob (YYYY-MM-DD), birth_time (HH:MM), birth_place, category and period. Return a dict with sample (boolean), title (string), details (mapping of labels to strings). Only change sample to false after validating real calculations. Do not echo personal inputs. Add abuse controls before exposing expensive computation.

## Transport
Use HTTPS in production. GET /prediction/submit provides the public key. POST /prediction/submit accepts compact JWE (application/jose) only. The browser uses RSA-OAEP-256 with A256GCM and a fresh response key. The backend accepts authenticated requests within a three-minute clock window. This window limits freshness but does not prevent every replay. The Next.js rate limit is per process. Keep request and response logging disabled. URLs, timing, sizes and public keys are not secret. The Python process needs plaintext to calculate results.
