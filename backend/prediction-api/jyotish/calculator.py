"""Replace calculate_prediction with your Jyotish engine. No AI or storage."""

def calculate_prediction(data: dict) -> dict:
    category = data["category"]
    samples = {
        "kundali": ("Birth chart", {"Rashi": "Mesha", "Lagna": "Simha",
            "Nakshatra": "Ashwini", "Planetary positions": "Moon 5° Aries · Sun 12° Leo",
            "Mahadasha": "Ketu"}),
        "numerology": ("Number profile", {"Life path": "7", "Expression": "3", "Personal year": "5"}),
        "career": ("Career & education", {"Focus": "Analytical work", "Practice": "Try a small research project."}),
        "love": ("Relationships", {"Focus": "Communication", "Reflection": "What helps you feel heard?"}),
        "finance": ("Financial outlook", {"Focus": "Saving habits", "Exercise": "Compare planned and actual spending."}),
        "daily": ("Personal outlook", {"Period": data["period"].title(), "Focus": {
            "daily": "Choose one priority for today.",
            "weekly": "Make time for one neglected task this week.",
            "monthly": "Review progress on a longer project this month."
        }[data["period"]]}),
    }
    title, details = samples[category]
    return {"sample": True, "title": title, "details": details}
