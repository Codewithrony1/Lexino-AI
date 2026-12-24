"""Prediction-only REST clients. Each turn produces at most one validated answer."""
import json
import logging
import os
import re
import time
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

log = logging.getLogger(__name__)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def settings(provider):
    model = os.getenv(provider + "_MODEL", "").strip()
    if provider == "GROQ" and not model:
        model = os.getenv("PREDICTION_MODEL", "").strip()
    return model, os.getenv(provider + "_API_KEY", "").strip()


def request_for(provider, model, key, system, context):
    headers = {"Content-Type": "application/json", "User-Agent": "LexinoPrediction/1.0"}
    if provider == "GROQ":
        url = "https://api.groq.com/openai/v1/chat/completions"
        headers["Authorization"] = "Bearer " + key
        body = {
            "model": model, "max_completion_tokens": 1200, "temperature": 0.35,
            "response_format": {"type": "json_object"},
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": context}],
        }
    else:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        headers["x-goog-api-key"] = key
        fields = {"answer": {"type": "STRING"}}
        placements = json.loads(context).get("placements")
        if placements:
            fields["factors"] = {
                "type": "ARRAY", "minItems": 1, "maxItems": 2,
                "items": {"type": "STRING", "enum": list(placements)},
            }
        schema = {"type": "OBJECT", "properties": fields, "required": list(fields)}
        body = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": context}]}],
            "generationConfig": {"responseMimeType": "application/json",
                                 "responseSchema": schema,
                                 "maxOutputTokens": 1200, "temperature": 0.35},
        }
    return Request(url, data=json.dumps(body).encode(), headers=headers)


def extract(provider, payload):
    if provider == "GROQ":
        choice = payload["choices"][0]
        if choice["finish_reason"] != "stop":
            return None
        content = choice["message"]["content"]
    else:
        choice = payload["candidates"][0]
        if choice["finishReason"] != "STOP":
            return None
        content = "".join(part["text"] for part in choice["content"]["parts"]
                          if not part.get("thought"))
    return json.loads(content)


def generate(system, context, validate):
    deadline = time.monotonic() + 30
    serialized = json.dumps(context, ensure_ascii=False)
    for provider in ("GROQ", "GEMINI"):
        model, key = settings(provider)
        pattern = r"[A-Za-z0-9_][A-Za-z0-9_./-]{0,127}" if provider == "GROQ" else r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}"
        if (
            not re.fullmatch(pattern, model)
            or ".." in model
            or not key
            or not key.isascii()
            or not key.isprintable()
        ):
            log.warning("%s configuration missing or invalid", provider)
            continue
        request = request_for(provider, model, key, system, serialized)
        for attempt in range(2):
            remaining = deadline - time.monotonic()
            if remaining < 1:
                return None
            try:
                with build_opener(NoRedirect).open(request, timeout=min(10, remaining)) as response:
                    output = extract(provider, json.loads(response.read(65536)))
                if output is None:
                    if provider == "GEMINI" and attempt == 0:
                        continue
                    break
                answer = validate(output)
                if answer:
                    return answer
                log.warning("%s rejected response", provider)
                if provider == "GEMINI" and attempt == 0:
                    request = request_for(provider, model, key, system +
                        "\nRetry with a concise, neutral explanation in plain text. "
                        "Avoid personal claims or definite predictions. Keep the JSON schema.", serialized)
                    continue
                break
            except HTTPError as exc:
                exc.close()
                if exc.code in (400, 401, 403, 404):
                    log.error("%s configuration or request rejected (%d)", provider, exc.code)
                    break
                log.warning("%s HTTP %d", provider, exc.code)
                if exc.code in (408, 429) or (exc.headers or {}).get("Retry-After"):
                    break
                if provider == "GEMINI" and 500 <= exc.code < 600 and attempt == 0:
                    continue
                if provider == "GEMINI":
                    break
                if not 500 <= exc.code < 600:
                    return None
            except (OSError, HTTPException):
                log.warning("%s transport unavailable", provider)
                if provider == "GEMINI" and attempt == 0:
                    continue
                break
            except (ValueError, KeyError, IndexError, TypeError, AttributeError):
                log.warning("%s invalid response", provider)
                break
            if attempt == 0 and provider == "GROQ":
                time.sleep(0.25)
    return None
