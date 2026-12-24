import unittest
from unittest.mock import patch

from conversation import chat
from routing import route

PROFILE = ["01/01/2000", "17:30", "Mumbai, IN"]


class ConversationTests(unittest.TestCase):
    def test_topics(self):
        for followup in ["What about IT?", "Government jobs?", "aur kab?", "Why?", "Hindi mein"]:
            with self.subTest(followup=followup):
                intent = route(["My career?", followup])
                self.assertEqual(intent.topic, "career")
        self.assertEqual(route(["My career?", "What about marriage?", "When?"]).topic, "relationships")

    def test_context_window(self):
        with patch("interpretation.generate", return_value="Reading") as generate:
            chat(["My career?", *PROFILE, "IT?", "And finance?", "Saving?", "How?"])
            context = generate.call_args.args[1]
            self.assertEqual(context["topic_question"], "And finance?")
            self.assertEqual(context["latest_question"], "How?")
            self.assertEqual(context["topic"], "finance")
            for item in PROFILE:
                self.assertNotIn(item, str(context))

    def test_general(self):
        with patch("conversation.calculate_prediction") as calc, patch("conversation.interpret", return_value="Explanation") as ai:
            self.assertEqual(chat(["Explain Rahu in astrology"]), "Explanation")
            self.assertIsNone(ai.call_args.args[1])
            calc.assert_not_called()

    def test_personal(self):
        with patch("conversation.interpret", return_value="Interpretation"):
            answer = chat(["What is Rahu?", *PROFILE, "And in my chart?"])
            self.assertIn("Rahu:", answer)
            self.assertIn("Swati", answer)

    def test_unsupported(self):
        with patch("conversation.calculate_prediction") as calc, patch("conversation.interpret") as ai:
            for question in ["My Mahadasha?", "My 10th house?", "My Life Path Number?", "My transits?"]:
                self.assertIn("can't verify", chat(["My career?", *PROFILE, question]))
            calc.assert_not_called()
            ai.assert_not_called()

    def test_birth_information(self):
        with patch("conversation.calculate_prediction") as calc:
            self.assertIn("Lagna", chat(["My career?", "Birth time unknown"]))
            self.assertIn("shehar", chat(["My career?", *PROFILE, "Birthplace: InvalidCity"]))
            self.assertIn("baje", chat(["My Lagna?", "01/01/2000"]))
            calc.assert_not_called()
