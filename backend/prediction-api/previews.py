"""Existing non-astrology previews only."""

def preview(data: dict):
    category = data["category"]
    samples = {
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
