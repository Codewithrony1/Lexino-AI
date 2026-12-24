import base64
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from memory import memory, MemoryRequest, Conflict
from jyotish.calculator import calculate_prediction


class MemoryTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "memory.sqlite"
        env = patch.dict(os.environ, PREDICTION_DATABASE_URL="", RENDER="",
                         PREDICTION_LOCAL_DB=str(self.path),
                         PREDICTION_STORAGE_KEY=base64.b64encode(os.urandom(32)).decode())
        env.start()
        self.addCleanup(env.stop)
        self.thread = uuid4()

    def call(self, action, owner="alice", **data):
        return memory(owner, MemoryRequest(category="memory", action=action, thread=self.thread, **data))

    def send(self, message, revision):
        return self.call("send", message=message, revision=revision, request_id=uuid4(), consent=True)

    def test_consent_ownership_and_delete(self):
        with self.assertRaises(ValueError):
            self.call("send", message="private", request_id=uuid4())
        self.assertFalse(self.call("recent"))
        self.send("My career?", 0)
        self.assertFalse(self.call("recent", "bob"))
        with self.assertRaises(Conflict):
            self.call("open", "bob")
        with self.assertRaises(Conflict):
            self.call("delete", "bob", revision=1)
        self.assertEqual(self.call("open")["turns"][0]["message"], "My career?")
        self.assertNotIn(b"My career?", self.path.read_bytes())
        self.call("delete", revision=1)
        self.assertFalse(self.call("recent"))

    def test_duplicate_and_stale(self):
        data = dict(message="Career?", request_id=uuid4(), consent=True)
        self.assertEqual(self.call("send", **data), self.call("send", **data))
        with self.assertRaises(Conflict):
            self.send("Stale?", 0)
        self.assertEqual(len(self.call("open")["turns"]), 1)

    @patch("conversation.calculate_prediction", wraps=calculate_prediction)
    @patch("conversation.interpret", return_value="Try mentoring")
    def test_profile_and_long_chat(self, interpret, calculate):
        messages = ["My career?", "01/01/2000", "17:30", "Mumbai, IN"] + ["Why?"] * 9
        for i, message in enumerate(messages):
            self.send(message, i)
        self.assertEqual(interpret.call_args.args[2], "Try mentoring")
        self.assertIn("My career?", interpret.call_args.args[0])
        self.assertEqual(len(self.call("open")["turns"]), len(messages))
        self.assertNotIn(b"Mumbai", self.path.read_bytes())
        self.thread = uuid4()
        self.send("What about IT?", 0)
        self.assertIn("My career?", interpret.call_args.args[0])
        self.assertEqual(interpret.call_args.args[2], "Try mentoring")
        self.thread = uuid4()
        self.assertIn("Swati", self.send("My Lagna?", 0)["answer"])
        self.assertEqual(calculate.call_count, 1)
        self.send("18:45", 1)
        self.assertEqual(calculate.call_count, 2)
        self.call("delete", revision=2)
        self.thread = uuid4()
        self.assertIn("date of birth", self.send("My Lagna?", 0)["answer"])
