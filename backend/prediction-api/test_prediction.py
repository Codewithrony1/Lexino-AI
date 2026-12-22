import unittest
from pydantic import ValidationError
from main import BirthData
from jyotish.calculator import calculate_prediction

class PredictionTests(unittest.TestCase):
    data = dict(name="Sample", dob="2000-02-29", birth_time="23:59", birth_place="Delhi", category="kundali")

    def test_validation(self):
        for field, value in [("dob","2001-02-29"), ("dob","2099-01-01"), ("birth_time","24:00"),
                             ("category","unknown"), ("name","  "), ("period","yearly")]:
            with self.subTest(field=field), self.assertRaises(ValidationError):
                BirthData(**{**self.data,field:value})

    def test_categories(self):
        for category in ["daily","love","finance","career","kundali","numerology"]:
            data = BirthData(**{**self.data,"category":category}).model_dump()
            result = calculate_prediction(data)
            self.assertTrue(result["sample"])
            self.assertTrue(result["details"])
            self.assertNotIn(data["name"], str(result["details"]))
