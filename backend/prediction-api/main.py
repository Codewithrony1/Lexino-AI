import asyncio
import hashlib
import json
import os
import secrets
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from datetime import date
from functools import lru_cache
from threading import Lock
from typing import Annotated, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from jwcrypto import jwe, jwk
from jwcrypto.common import base64url_decode
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.concurrency import run_in_threadpool

from conversation import chat, locate
from jyotish.calculator import calculate_prediction, validate_ephemeris
from memory import Conflict, MemoryRequest, memory
from previews import preview

load_dotenv()

_REPLAY_WINDOW_SEC = 180
_REPLAY_MAX_ENTRIES = 4096
_replay_lock = Lock()
_replay_seen: OrderedDict[str, float] = OrderedDict()

_PREDICT_SEMAPHORE = asyncio.Semaphore(int(os.getenv("PREDICTION_MAX_CONCURRENCY", "8")))
_RATE_LOCK = Lock()
_RATE_BUCKETS: dict[str, list[float]] = {}
_RATE_MAX_PER_MIN = int(os.getenv("PREDICTION_RATE_LIMIT_PER_MIN", "30"))


def _check_and_record_replay(compact_jwe: str) -> bool:
    digest = hashlib.sha256(compact_jwe.encode("ascii")).hexdigest()
    now = time.time()
    with _replay_lock:
        while _replay_seen:
            oldest_key, oldest_exp = next(iter(_replay_seen.items()))
            if oldest_exp <= now:
                _replay_seen.popitem(last=False)
            else:
                break
        if digest in _replay_seen:
            return False
        if len(_replay_seen) >= _REPLAY_MAX_ENTRIES:
            _replay_seen.popitem(last=False)
        _replay_seen[digest] = now + _REPLAY_WINDOW_SEC
        return True


def _check_rate_limit(key: str) -> bool:
    now = time.time()
    cutoff = now - 60.0
    with _RATE_LOCK:
        if len(_RATE_BUCKETS) > 1000:
            _RATE_BUCKETS.clear()
        hits = [t for t in _RATE_BUCKETS.get(key, []) if t > cutoff]
        if len(hits) >= _RATE_MAX_PER_MIN:
            _RATE_BUCKETS[key] = hits
            return False
        hits.append(now)
        _RATE_BUCKETS[key] = hits
        return True


@asynccontextmanager
async def lifespan(app):
    await run_in_threadpool(validate_ephemeris)
    yield


_enable_docs = os.getenv("ENABLE_API_DOCS") == "1"
app = FastAPI(
    title="Lexino Prediction API",
    lifespan=lifespan,
    docs_url="/docs" if _enable_docs else None,
    redoc_url="/redoc" if _enable_docs else None,
    openapi_url="/openapi.json" if _enable_docs else None,
)
origins = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3011")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[s.strip().rstrip("/") for s in origins.split(",") if s.strip()],
    allow_methods=["POST", "GET"],
    allow_headers=["Content-Type"],
)

_SECURITY_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}


class ChatData(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    category: Literal["chat"]
    messages: list[Annotated[str, Field(min_length=1, max_length=400)]] = Field(min_length=1, max_length=8)


class BirthData(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1, max_length=100)
    dob: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    birth_time: str = Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    birth_place: str | None = Field(default=None, min_length=1, max_length=160)
    lat: float | None = Field(default=None, gt=-90, lt=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    timezone: str = Field(default="Asia/Kolkata", max_length=64, pattern=r"^[A-Za-z0-9_+/-]+$")
    category: Literal["kundali", "numerology", "career", "love", "finance", "daily"] = "kundali"
    period: Literal["daily", "weekly", "monthly"] = "daily"

    @field_validator("dob")
    @classmethod
    def validate_date(cls, value: str) -> str:
        if date.fromisoformat(value) > date.today():
            raise ValueError("Future date")
        return value


@app.exception_handler(RequestValidationError)
async def invalid_input(request: Request, exc: RequestValidationError):
    return JSONResponse({"detail": "Check your birth details and category."}, status_code=422, headers=_SECURITY_HEADERS)


@app.get("/health")
def health():
    try:
        validate_ephemeris()
    except Exception:
        return JSONResponse({"status": "unavailable"}, status_code=503, headers=_SECURITY_HEADERS)
    return JSONResponse({"status": "ok"}, headers=_SECURITY_HEADERS)


@lru_cache(maxsize=1)
def private_key():
    key = jwk.JWK.from_json(os.environ["PREDICTION_PRIVATE_JWK"])
    if key.key_type != "RSA" or len(base64url_decode(key.export_public(as_dict=True)["n"])) < 256:
        raise ValueError("Invalid RSA private key")
    return key


@app.post("/api/predict")
async def predict(request: Request):
    headers = dict(_SECURITY_HEADERS)
    token = os.getenv("PREDICTION_SERVICE_TOKEN", "")
    if len(token) < 32 or not os.getenv("PREDICTION_PRIVATE_JWK"):
        return Response(status_code=503, headers=headers)
    if not secrets.compare_digest(request.headers.get("authorization", "").encode(), ("Bearer " + token).encode()):
        return Response(status_code=401, headers=headers)
    if request.headers.get("content-type") != "application/jose":
        return Response(status_code=415, headers=headers)

    rate_key = request.headers.get("x-prediction-owner") or (request.client.host if request.client else "global")
    if not _check_rate_limit(rate_key):
        return Response(status_code=429, headers=headers)

    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            return Response(status_code=413, headers=headers)
        raw.extend(chunk)

    try:
        compact = raw.decode("ascii")
        expected = {"alg": "RSA-OAEP-256", "enc": "A256GCM"}
        if compact.count(".") != 4 or json.loads(base64url_decode(compact.split(".")[0])) != expected:
            raise ValueError()
        if not _check_and_record_replay(compact):
            return Response(status_code=409, headers=headers)
        envelope = jwe.JWE(algs=["RSA-OAEP-256", "A256GCM"])
        envelope.deserialize(compact, key=private_key())
        payload = json.loads(envelope.payload)
        issued = payload.get("issued")
        if type(issued) is not int or abs(time.time() - issued) > _REPLAY_WINDOW_SEC:
            raise ValueError()
        schema = {"chat": ChatData, "memory": MemoryRequest}.get(payload["data"].get("category"), BirthData)
        data = schema.model_validate(payload["data"])
        reply = jwk.JWK(kty="oct", k=payload["reply"])
        if len(base64url_decode(payload["reply"])) != 32:
            raise ValueError()
    except Exception:
        return Response(status_code=422, headers=headers)

    if _PREDICT_SEMAPHORE.locked():
        return Response(status_code=429, headers=headers)

    async with _PREDICT_SEMAPHORE:
        try:
            if isinstance(data, MemoryRequest):
                owner = request.headers.get("x-prediction-owner")
                if not owner:
                    return Response(status_code=401, headers=headers)
                result = await run_in_threadpool(memory, owner, data)
            elif isinstance(data, ChatData):
                if request.headers.get("x-prediction-allow-chat") != "1":
                    return Response(status_code=401, headers=headers)
                result = await run_in_threadpool(chat, data.messages)
            elif data.category == "kundali":
                inputs = data.model_dump()
                if data.lat is None and data.lon is None and data.birth_place:
                    inputs.update(await run_in_threadpool(locate, data.birth_place))
                elif data.lat is None or data.lon is None:
                    return Response(status_code=422, headers=headers)
                result = await run_in_threadpool(calculate_prediction, inputs)
            else:
                result = preview(data.model_dump())

            message = json.dumps({"category": data.category, "result": result}).encode()
            encrypted = jwe.JWE(message, protected={"alg": "dir", "enc": "A256GCM"})
            encrypted.add_recipient(reply)
            return Response(encrypted.serialize(compact=True), media_type="application/jose", headers=headers)
        except Conflict:
            return Response(status_code=409, headers=headers)
        except ValueError:
            return Response(status_code=422, headers=headers)
        except Exception:
            return Response(status_code=503, headers=headers)
