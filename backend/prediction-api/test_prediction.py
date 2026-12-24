import unittest
import asyncio
import os
import shutil
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch
from main import app, health, lifespan
from jyotish.calculator import FILES, BODIES, ephemeris_path, validate_ephemeris, longitude

import swisseph as swe
from pydantic import ValidationError
from main import BirthData
from jyotish.calculator import calculate_prediction, julian_day, rashi
from previews import preview


class PredictionTests(unittest.TestCase):
    data = dict(name="Test", dob="2000-01-01", birth_time="17:30", lat=28, lon=77)

    def test_validation(self):
        for field, value in [("dob","2001-02-29"), ("dob","2099-01-01"), ("birth_time","24:00"),
                             ("lat",91), ("lon",-181), ("category","unknown"), ("name","  ")]:
            with self.subTest(field=field), self.assertRaises(ValidationError):
                BirthData(**{**self.data,field:value})

    def test_time(self):
        self.assertEqual(julian_day(self.data), 2451545.0)
        self.assertEqual(julian_day(dict(self.data, birth_time="00:30")), swe.julday(1999,12,31,19))
        for day, hour in [("2024-03-10","02:30"), ("2024-11-03","01:30")]:
            with self.assertRaises(ValueError):
                julian_day(dict(self.data,dob=day,birth_time=hour,timezone="America/New_York"))

    def test_chart(self):
        chart = calculate_prediction(self.data)
        self.assertEqual(chart["rashi"],"Tula")
        self.assertEqual(chart["nakshatra"],"Swati")
        asc = swe.houses_ex(2451545,28,77,b"P",swe.FLG_SIDEREAL)[1][0]
        self.assertEqual(chart["lagna"],rashi(asc))
        planets = chart["planets"]
        self.assertEqual(len(planets),9)
        self.assertAlmostEqual((planets["Ketu"]["degree"]-planets["Rahu"]["degree"])%360,180)
        self.assertAlmostEqual(asc, 75.847673, places=5)
        self.assertEqual(chart["lagna"], "Mithuna")
        expected = dict(Surya=256.515696, Chandra=199.470529, Mangal=304.110080,
                        Budh=248.036054, Guru=1.399865, Shukra=217.712566,
                        Shani=16.542441, Rahu=101.187424, Ketu=281.187424)
        for label, degree in expected.items():
            self.assertAlmostEqual(planets[label]["degree"], degree, places=5)

    def test_swiss_flags(self):
        validate_ephemeris()
        for body in BODIES.values():
            _, flags = swe.calc_ut(2451545, body, swe.FLG_SWIEPH | swe.FLG_SIDEREAL)
            self.assertTrue(flags & swe.FLG_SWIEPH)
            self.assertFalse(flags & swe.FLG_MOSEPH)
        with patch.object(swe, "calc_ut", return_value=((0,), swe.FLG_MOSEPH)):
            with self.assertRaisesRegex(RuntimeError, "Swiss Ephemeris required"):
                longitude(2451545, swe.SUN)

    def test_boundaries(self):
        for day, clock in [("1800-01-01","00:00"), ("2399-12-31","23:59")]:
            chart = calculate_prediction(dict(self.data, dob=day, birth_time=clock, timezone="UTC"))
            self.assertEqual(len(chart["planets"]), 9)
        for day in ("1799-12-31", "2400-01-01"):
            with self.assertRaises(ValueError):
                julian_day(dict(self.data, dob=day, timezone="UTC"))

    def test_missing_and_corrupt_data(self):
        async def start():
            async with lifespan(app):
                self.fail("Invalid data accepted")

        source = ephemeris_path()
        for filename in FILES:
            with self.subTest(filename=filename), TemporaryDirectory() as root:
                for other in FILES:
                    if other != filename:
                        shutil.copy(source / other, root)
                with patch.dict(os.environ, EPHE_PATH=root):
                    with self.assertRaisesRegex(RuntimeError, "Missing or unreadable"):
                        asyncio.run(start())
                    self.assertEqual(health().status_code, 503)
                    (Path(root) / filename).write_bytes(b"corrupt")
                    with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                        asyncio.run(start())
                    self.assertEqual(health().status_code, 503)
        response = health()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.body, b'{"status":"ok"}')

    def test_previews(self):
        for category in ["daily","love","finance","career","numerology"]:
            self.assertTrue(preview(dict(category=category,period="daily"))["sample"])

    def test_chat_question_and_followup(self):
        from conversation import chat
        from unittest.mock import patch
        messages = ["When will I meet my partner?", "01/01/2000", "5:30 PM", "Mumbai, IN", "What career suits me?"]
        with patch("conversation.interpret", return_value="Personal insight") as ai:
            self.assertIn("Personal insight", chat(messages))
            self.assertEqual(ai.call_args.args[0], [messages[0],messages[-1]])
        with patch("conversation.interpret", return_value=None):
            self.assertIn("available nahi", chat(messages))

    def test_hinglish(self):
        from conversation import chat
        from unittest.mock import patch
        self.assertIn("Aaj kis", chat(["Hi"]))
        self.assertIn("relationship", chat(["Mujhe partner kab milega?"]))
        with patch("conversation.interpret", return_value="Aapke liye") as ai:
            chat(["Meri job kab lagegi?", "01/01/2000", "17:30", "Mumbai", "aur kaise"])
            self.assertEqual(ai.call_args.args[0], ["Meri job kab lagegi?", "aur kaise"])
