import os
import json
import secrets
import time
from functools import lru_cache
from jwcrypto import jwk, jwe
from jwcrypto.common import base64url_decode
from datetime import date
from typing import Literal

from dotenv import load_dotenv
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from contextlib import asynccontextmanager
from jyotish.calculator import calculate_prediction, validate_ephemeris
from previews import preview
from memory import MemoryRequest, Conflict, memory
from conversation import chat, locate
from starlette.concurrency import run_in_threadpool

load_dotenv()


@asynccontextmanager
async def lifespan(app):
    await run_in_threadpool(validate_ephemeris)
    yield


app = FastAPI(title="Lexino Prediction API", lifespan=lifespan)
origins = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3011")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[s.strip().rstrip("/") for s in origins.split(",") if s.strip()],
    allow_methods=["POST", "GET"],
    allow_headers=["Content-Type"],
)


class ChatData(BaseModel):
    category: Literal["chat"]
    messages: list[str] = Field(min_length=1, max_length=8)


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
    return JSONResponse({"detail": "Check your birth details and category."}, status_code=422)


@app.get("/health")
def health():
    try:
        validate_ephemeris()
    except Exception:
        return JSONResponse({"status": "unavailable"}, status_code=503)
    return {"status": "ok"}


@lru_cache(maxsize=1)
def private_key():
    return jwk.JWK.from_json(os.environ["PREDICTION_PRIVATE_JWK"])


@app.post("/api/predict")
async def predict(request: Request):
    headers = {"Cache-Control": "no-store"}
    token = os.getenv("PREDICTION_SERVICE_TOKEN", "")
    if len(token) < 32 or not os.getenv("PREDICTION_PRIVATE_JWK"):
        return Response(status_code=503, headers=headers)
    if not secrets.compare_digest(request.headers.get("authorization", "").encode(), ("Bearer "+token).encode()):
        return Response(status_code=401, headers=headers)
    if request.headers.get("content-type") != "application/jose":
        return Response(status_code=415, headers=headers)
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            return Response(status_code=413, headers=headers)
        raw.extend(chunk)
    try:
        compact = raw.decode("ascii")
        expected = {"alg":"RSA-OAEP-256","enc":"A256GCM"}
        if compact.count(".") != 4 or json.loads(base64url_decode(compact.split(".")[0])) != expected:
            raise ValueError()
        envelope = jwe.JWE(algs=["RSA-OAEP-256", "A256GCM"])
        envelope.deserialize(compact, key=private_key())
        payload = json.loads(envelope.payload)
        if abs(time.time() - int(payload["issued"])) > 180:
            raise ValueError()
        schema = {"chat": ChatData, "memory": MemoryRequest}.get(payload["data"].get("category"), BirthData)
        data = schema.model_validate(payload["data"])
        reply = jwk.JWK(kty="oct", k=payload["reply"])
        if len(base64url_decode(payload["reply"])) != 32:
            raise ValueError()
    except Exception:
        return Response(status_code=422, headers=headers)
    try:
        if isinstance(data, MemoryRequest):
            owner = request.headers.get("x-prediction-owner")
            if not owner:
                return Response(status_code=401, headers=headers)
            result = await run_in_threadpool(memory, owner, data)
        elif isinstance(data, ChatData):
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
        encrypted = jwe.JWE(message, protected={"alg":"dir","enc":"A256GCM"})
        encrypted.add_recipient(reply)
        return Response(encrypted.serialize(compact=True), media_type="application/jose", headers=headers)
    except Conflict:
        return Response(status_code=409, headers=headers)
    except ValueError:
        return Response(status_code=422, headers=headers)
    except Exception:
        return Response(status_code=503, headers=headers)
