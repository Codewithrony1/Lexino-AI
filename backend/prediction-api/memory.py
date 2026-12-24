"""Opt-in Prediction storage. The authenticated gateway supplies the owner."""
import base64
import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import contextmanager, closing
from pathlib import Path
from typing import Literal
from uuid import UUID

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import BaseModel, ConfigDict, Field

from conversation import chat


class MemoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    category: Literal["memory"]
    action: Literal["recent", "open", "send", "delete"]
    thread: UUID | None = None
    message: str | None = Field(default=None, min_length=1, max_length=400)
    request_id: UUID | None = None
    revision: int = Field(default=0, ge=0)
    consent: bool = False


class Conflict(Exception):
    pass


def previous_topic(execute, owner, message):
    """Carry only a short continuation of the user's most recent saved chat."""
    if not re.match(r"^(?:and\b|aur\b|phir\b|why\b|what about\b|continue\b|last time\b|pichl|वही|और)", message, re.I):
        return {}
    row = execute("""SELECT thread_id, payload FROM prediction_memory
                     WHERE owner_id=? AND thread_id <> 'profile'
                     ORDER BY updated_ms DESC LIMIT 1""", (owner,)).fetchone()
    if not row:
        return {}
    context = read(owner, row[0], row[1])["context"]
    return {key: context[key] for key in ("questions", "previous") if key in context}


@contextmanager
def database():
    url = os.getenv("PREDICTION_DATABASE_URL")
    local = os.getenv("PREDICTION_LOCAL_DB")
    if url:
        import psycopg
        with psycopg.connect(url, connect_timeout=5) as db:
            yield lambda sql, params: db.execute(sql.replace("?", "%s"), params)
    elif local and not os.getenv("RENDER"):
        with closing(sqlite3.connect(local)) as db, db:
            db.executescript(Path(__file__).with_name("memory.sql").read_text())
            yield db.execute
    else:
        raise RuntimeError("Prediction storage unavailable")


def cipher():
    key = base64.b64decode(os.environ["PREDICTION_STORAGE_KEY"], validate=True)
    if len(key) != 32:
        raise RuntimeError("Invalid storage key")
    return AESGCM(key)


def seal(owner, thread, data):
    nonce = os.urandom(12)
    body = json.dumps(data, ensure_ascii=False).encode()
    encrypted = cipher().encrypt(nonce, body, f"{owner}:{thread}".encode())
    return base64.b64encode(nonce + encrypted).decode()


def read(owner, thread, payload):
    raw = base64.b64decode(payload)
    return json.loads(cipher().decrypt(raw[:12], raw[12:], f"{owner}:{thread}".encode()))


def load(execute, owner, thread):
    row = execute("SELECT revision, payload FROM prediction_memory WHERE owner_id=? AND thread_id=?",
                  (owner, thread)).fetchone()
    return (row[0], read(owner, thread, row[1])) if row else (0, {})


def save(execute, owner, thread, revision, data, now):
    payload = seal(owner, thread, data)
    if revision:
        result = execute("""UPDATE prediction_memory SET revision=revision+1, updated_ms=?, payload=?
                            WHERE owner_id=? AND thread_id=? AND revision=?""",
                         (now, payload, owner, thread, revision))
    else:
        result = execute("""INSERT INTO prediction_memory VALUES (?, ?, 1, ?, ?)
                            ON CONFLICT (owner_id,thread_id) DO NOTHING""", (owner, thread, now, payload))
    if result.rowcount != 1:
        raise Conflict()


def memory(owner, request):
    if not owner:
        raise ValueError("Missing account")
    owner = hashlib.sha256(owner.encode()).hexdigest()
    thread = str(request.thread)
    with database() as execute:
        if request.action == "recent":
            rows = execute("""SELECT thread_id, updated_ms, payload FROM prediction_memory
                              WHERE owner_id=? AND thread_id <> 'profile'
                              ORDER BY updated_ms DESC LIMIT 100""", (owner,)).fetchall()
            return [dict(id=key, updatedAt=updated, title=read(owner, key, blob)["title"])
                    for key, updated, blob in rows]
        if not request.thread:
            raise ValueError("Missing conversation")
        revision, state = load(execute, owner, thread)
        if request.action == "open":
            if not revision:
                raise Conflict()
            return dict(revision=revision, turns=state["turns"])
        profile_rev, profile = load(execute, owner, "profile")
        if request.action == "delete":
            if revision != request.revision or not revision:
                raise Conflict()
            if execute("DELETE FROM prediction_memory WHERE owner_id=? AND thread_id=? AND revision=?",
                       (owner, thread, revision)).rowcount != 1:
                raise Conflict()
            if profile.get("source") == thread:
                execute("DELETE FROM prediction_memory WHERE owner_id=? AND thread_id='profile' AND revision=?",
                        (owner, profile_rev))
            return {"deleted": True}
        if not request.consent or not request.message or not request.request_id:
            raise ValueError("Explicit consent and message required")
        request_id = str(request.request_id)
        for turn in state.get("turns", []):
            if turn["id"] == request_id:
                return dict(answer=turn["answer"], revision=revision)
        if revision != request.revision:
            raise Conflict()
        if not state:
            context = profile.get("context", {}).copy()
            context.update(previous_topic(execute, owner, request.message))
            state = dict(turns=[], context=context, title="Predict LAIs")

    # Never hold a database connection during model generation.
    context = state["context"]
    prior = context.get("details", {}).copy()
    answer = chat([request.message], context)
    now = int(time.time() * 1000)
    state["turns"].append(dict(id=request_id, message=request.message, answer=answer, timestamp=now))
    if state["title"] == "Predict LAIs" and context.get("questions"):
        state["title"] = context["questions"][-1][:46]
    details = context.get("details", {})
    with database() as execute:
        save(execute, owner, thread, revision, state, now)
        if details != prior and "dob" in details:
            reusable = {k: context[k] for k in ("details", "cache") if k in context}
            save(execute, owner, "profile", profile_rev, dict(source=thread, context=reusable), now)
    return dict(answer=answer, revision=revision + 1)
