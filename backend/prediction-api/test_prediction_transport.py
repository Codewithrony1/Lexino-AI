import json
import os
import time
import unittest
from unittest.mock import patch

from fastapi import Request
from jwcrypto import jwe, jwk

from main import predict, private_key


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_chat_requires_permission(self):
        await self.check_chat(False)

    async def test_encrypted_chat(self):
        await self.check_chat(True)

    async def check_chat(self, allowed):
        private = jwk.JWK.generate(kty="RSA", size=2048)
        reply = jwk.JWK.generate(kty="oct", size=256)
        payload = {"issued": int(time.time()), "reply": reply["k"],
                   "data": {"category": "chat", "messages": ["Who are you?"]}}
        envelope = jwe.JWE(json.dumps(payload).encode(),
                           protected={"alg": "RSA-OAEP-256", "enc": "A256GCM"})
        envelope.add_recipient(jwk.JWK.from_json(private.export_public()))

        async def receive():
            return {"type": "http.request", "body": envelope.serialize(compact=True).encode()}

        token = os.urandom(32).hex()
        request = Request({"type": "http", "headers": [
            (b"content-type", b"application/jose"),
            (b"x-prediction-allow-chat", b"1" if allowed else b"0"),
            (b"authorization", ("Bearer " + token).encode()),
        ]}, receive)
        private_key.cache_clear()
        self.addCleanup(private_key.cache_clear)
        with patch.dict(os.environ, PREDICTION_SERVICE_TOKEN=token, PREDICTION_PRIVATE_JWK=private.export_private()):
            response = await predict(request)
        if not allowed:
            self.assertEqual(response.status_code, 401)
            return
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.media_type, "application/jose")
        decoded = jwe.JWE(algs=["dir", "A256GCM"])
        decoded.deserialize(response.body.decode(), key=reply)
        result = json.loads(decoded.payload)
        self.assertEqual(result["category"], "chat")
        self.assertIn("Predict LAIs", result["result"])
