"""Resolve the most recent explicit request within the supplied user turns."""
import re
from dataclasses import dataclass

TOPICS = {
    "career": r"career|jobs?|business|naukri|education|studies|करियर|नौकरी",
    "relationships": r"relationships?|partner|marriage|love|shaadi|shadi|pyaar|शादी",
    "finance": r"money|wealth|financial|finance|paise|paisa|धन",
    "personality": r"personality|strengths|weaknesses",
}
BODIES = {
    "sun": "Surya", "moon": "Chandra", "mars": "Mangal", "mercury": "Budh",
    "jupiter": "Guru", "venus": "Shukra", "saturn": "Shani", "rahu": "Rahu", "ketu": "Ketu",
}
BODIES.update({name.lower(): name for name in list(BODIES.values())})
UNSUPPORTED = re.compile(
    r"\b(?:houses?|(?:maha\s*|antar\s*)?dashas?|transits?|yogas?|doshas?|aspects?|"
    r"conjunctions?|pada|compatibility|numerology|life path|personal year|"
    r"(?:destiny|expression|name|lucky) number|bhav|gochar|महादशा|दशा|भाव)\b")
PERSONAL = re.compile(r"\b(?:my|mine|me|i|mera|meri|mere|mujhe|apni|मेरी|मेरा|मेरे)\b")
GENERAL = re.compile(r"\b(?:what (?:is|are|does)|how (?:do|does)|meaning|explain|define|difference between|in astrology|generally|kya hai|matlab|samjhao|qué (?:es|significa)|qu'est-ce|que signifie|was (?:ist|bedeutet))\b|मतलब|क्या है|समझाओ|とは|是什么|ما معنى")
CHART_REQUEST = re.compile(r"\b(?:kundali|kundli|birth chart|natal chart|horoscope|my future|predict my|mera bhavishya)\b|कुंडली|मेरा भविष्य")
FOLLOW_UP = re.compile(r"^(?:and|also|what about|aur|phir|continue)\b|^(?:why|how|when|kyun|kab)\s*[?!.]*$")
UNKNOWN_TIME = re.compile(r"(?:time|samay|समय).*(?:unknown|nahi|nhi|नहीं|unsure)|(?:don't know|do not know|unknown|unsure|no birth).*time", re.I)


@dataclass(frozen=True)
class Intent:
    kind: str = "chart"
    topic: str = "kundali"
    anchor: int = 0
    body: str = ""


def route(questions):
    intent = Intent()
    for index, question in enumerate(questions):
        text = question.casefold()
        topic = next((key for key, pattern in TOPICS.items()
                      if re.search(rf"\b(?:{pattern})\b", text)), None)
        unsupported = UNSUPPORTED.search(text)
        body = next((value for key, value in BODIES.items() if re.search(rf"\b{key}\b", text)), "")
        chart = re.search(r"\b(kundali|kundli|chart|lagna|ascendant|nakshatra|rashi|लग्न|राशि|कुंडली)\b", text)
        if not PERSONAL.search(text) and GENERAL.search(text):
            intent = Intent("general", "unsupported" if unsupported else topic or "general", index, body)
        elif unsupported:
            kind = "unsupported" if PERSONAL.search(text) or CHART_REQUEST.search(text) else "general"
            intent = Intent(kind, "unsupported", index)
        elif intent.topic == "unsupported" and PERSONAL.search(text) and not (body or topic) and "my chart" in text:
            intent = Intent("unsupported", "unsupported", index)
        elif CHART_REQUEST.search(text) or (PERSONAL.search(text) and (body or chart or topic)):
            intent = Intent("chart", topic or "kundali", index, body or (intent.body if "my chart" in text else ""))
        elif PERSONAL.search(text) and intent.kind == "general":
            if re.search(r"\b(?:my (?:chart|kundali|life)|for me)\b", text):
                intent = Intent("unsupported" if intent.topic == "unsupported" else "chart", intent.topic, intent.anchor, intent.body)
            else:
                intent = Intent("general", "general", index)
        elif index and (FOLLOW_UP.search(text) or len(text.split()) < 3):
            if topic and intent.kind == "chart":
                intent = Intent("chart", topic, index, body)
        else:
            intent = Intent("general", topic or "general", index, body)
    return intent
