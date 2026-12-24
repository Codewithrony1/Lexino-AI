"""Offline birthplace lookup and conversational collection of chart inputs."""
import re
import unicodedata
from datetime import datetime
from functools import lru_cache

from geonamescache import GeonamesCache

from jyotish.calculator import calculate_prediction
from interpretation import interpret
from routing import route, UNKNOWN_TIME
from identity_policy import IDENTITY, IDENTITY_QUERY
from chat_language import language_request, localize, prompt

SMALL_TALK = {
    "greeting": re.compile(r"(?:hi|hello|hey|namaste|namaskar|hola|bonjour|नमस्ते|good morning|good evening)", re.I),
    "check_in": re.compile(r"(?:(?:hi|hello|hey)[,! ]+)?(?:how are you(?: doing)?|how(?:'s| is) it going|what(?:'s| is) up|(?:aap|tum) kaise ho|आप कैसे हैं)", re.I),
    "thanks": re.compile(r"(?:thanks(?: a lot)?|thank you(?: so much)?|shukriya|dhanyavaad|धन्यवाद|gracias|merci)", re.I),
    "acknowledge": re.compile(r"(?:ok(?:ay)?|got it|cool|nice|sounds good|theek hai|ठीक है)", re.I),
    "goodbye": re.compile(r"(?:bye|goodbye|see you(?: later)?|good night|alvida|अलविदा|adiós|au revoir)", re.I),
}


def small_talk(message):
    text = message.strip(" .!?।")
    return next((kind for kind, pattern in SMALL_TALK.items() if pattern.fullmatch(text)), None)
GLOSSARY = {
    "lagna|ascendant": "Lagna, also called the Ascendant, is the zodiac sign rising on the eastern horizon at the time and place of birth.",
    "rashi": "Rashi means zodiac sign. In Jyotish, Janma Rashi refers to the sign occupied by the Moon at birth.",
    "nakshatra": "A nakshatra is one of 27 divisions of the sky used in Jyotish. Janma Nakshatra is the division occupied by the Moon at birth.",
    "kundali|kundli|birth chart": "A kundali is a birth chart that maps astronomical positions for a person's birth date, time and place.",
    "rahu|ketu": "Rahu and Ketu are the ascending and descending lunar nodes, where the Moon's orbit crosses the apparent path of the Sun.",
}


def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(c))


@lru_cache(maxsize=1)
def cities():
    index = {}
    for city in GeonamesCache().get_cities().values():
        index.setdefault(normalize(city["name"]), []).append(city)
    return index


def locate(place):
    city, _, country = normalize(place).partition(",")
    matches = cities().get(city.strip(), [])
    code = country.strip().upper()
    if code == "INDIA":
        code = "IN"
    if code:
        matches = [c for c in matches if c["countrycode"] == code]
    if len(matches) != 1:
        raise ValueError("Unknown or ambiguous birthplace")
    c = matches[0]
    return dict(lat=c["latitude"], lon=c["longitude"], timezone=c["timezone"], city=c["name"])


def chat(messages, context=None):
    if not messages or not messages[-1].strip():
        raise ValueError("Empty conversation")
    if context is None:
        context = {}
    language = context.get("language")
    details = context.setdefault("details", {"name": "You"})
    questions = context.get("questions", []).copy()
    unknown_time = context.get("unknown_time", False)
    for message in messages:
        text = message.strip()
        preference = language_request(text)
        if preference:
            language = preference
            context["language"] = language
            continue
        if small_talk(text):
            continue
        if IDENTITY_QUERY.search(text):
            continue
        if UNKNOWN_TIME.search(text):
            details.pop("birth_time", None)
            unknown_time = True
            continue
        if "?" in text:
            question, _, rest = text.partition("?")
            if not re.search(r"\d{1,2}[:/-]\d", question):
                questions.append(question[:399] + "?")
                text = rest.strip()
                if not text:
                    continue
        date = re.search(r"\b(\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})\b", text)
        if date:
            value = date[0].replace("/", "-")
            try:
                dob = datetime.strptime(value, "%Y-%m-%d" if len(value.split("-")[0]) == 4 else "%d-%m-%Y")
                if dob.date() > datetime.now().date():
                    raise ValueError()
                details["dob"] = dob.date().isoformat()
            except ValueError:
                details.pop("dob", None)
            text = text.replace(date[0], " ")
        clock = re.search(r"\b(\d{1,2}):(\d{2})\s*(am|pm)?\b", text, re.I)
        if clock:
            try:
                unknown_time = False
                fmt = "%I:%M %p" if clock[3] else "%H:%M"
                value = f"{clock[1]}:{clock[2]} {clock[3] or ''}".strip()
                details["birth_time"] = datetime.strptime(value, fmt).strftime("%H:%M")
            except ValueError:
                details.pop("birth_time", None)
            text = text.replace(clock[0], " ")
        place = re.split(r"\b(?:in|place:|birthplace:)\s+", text.strip(), flags=re.I)[-1].strip(" ,.")
        place = re.sub(r"^(born|on|at)\b[, ]*", "", place, flags=re.I).strip(" ,")
        try:
            details.update(locate(place))
        except ValueError:
            # Keep separate DOB/time/place replies out of the model request.
            if re.match(r"^(?:place|birthplace):", text, re.I):
                for key in ("city", "timezone", "lat", "lon"):
                    details.pop(key, None)
                continue
            if not date and not clock and text:
                questions.append(text[:400])
    if IDENTITY_QUERY.search(messages[-1]):
        return localize(IDENTITY, language, hindi="मैं Predict LAIs हूँ, आपका ज्योतिष सहायक।")
    casual = small_talk(messages[-1])
    if casual:
        return prompt(casual, language)
    intent = route(questions)
    if len(questions) > 6:
        questions = [questions[intent.anchor], *questions[-5:]] if intent.anchor < len(questions)-5 else questions[-6:]
    context.update(questions=questions, topic=intent.topic, unknown_time=unknown_time)
    if context.get("cache", {}).get("profile") != details:
        context.pop("cache", None)

    def explain(chart):
        previous = context.get("previous")
        options = {"language": language} if language else {}
        answer = interpret(questions, chart, previous, **options) if previous else interpret(questions, chart, **options)
        if answer:
            context["previous"] = answer[:600]
        return answer

    if intent.kind == "unsupported":
        return prompt("unsupported", language)
    if intent.kind == "general":
        answer = explain(None)
        if answer:
            return answer
        subject = questions[intent.anchor]
        for terms, definition in GLOSSARY.items():
            if re.fullmatch(rf"\s*(?:(?:what is|explain|define)\s+)?(?:{terms})\s*[?.!]*", subject, re.I):
                return localize(definition, language or "English")
        return prompt("retry", language)
    if unknown_time:
        return prompt("unknown_time", language)
    if not questions and len(details) == 1:
        return prompt("greeting", language)
    if "dob" not in details:
        if language:
            return prompt("date", language)
        topic = questions[-1].lower() if questions else ""
        intro = "Chaliye, aapki kundali dekhte hain."
        if re.search(r"partner|shaadi|shadi|pyaar|love|relationship", topic):
            intro = "Exact date batana possible nahi hai, par aapki kundali se relationship ke kuch patterns samajh sakte hain."
        elif re.search(r"career|job|business|naukri", topic):
            intro = "Chaliye, dekhte hain ki aapke career ke liye kaun si directions explore karna useful ho sakta hai."
        return intro + " " + prompt("date", language)
    if "birth_time" not in details:
        return prompt("time", language)
    if "lat" not in details:
        return prompt("place", language)
    cache = context.get("cache", {})
    if cache.get("version") == 1 and cache.get("profile") == details:
        chart = cache["chart"]
    else:
        chart = calculate_prediction(details)
        context["cache"] = dict(version=1, profile=details.copy(), chart=chart)
    if questions:
        answer = explain(chart)
        if answer:
            if intent.body and f"{intent.body}:" not in answer:
                position = chart["planets"][intent.body]
                answer += f"\n{intent.body}: {position['rashi']} ({position['degree']:.4f}\u00b0)"
            notice = localize("This is a traditional astrology reading and may contain errors.", language,
                              "Yeh traditional astrology ki reading hai. AI se galti ho sakti hai.",
                              "यह पारंपरिक ज्योतिष की व्याख्या है और इसमें त्रुटियाँ हो सकती हैं।")
            return (answer + f"\n\nRashi: {chart['rashi']} · Lagna: {chart['lagna']} · "
                    f"Nakshatra: {chart['nakshatra']}\n" + notice)
    intro = localize("The interpretation is unavailable. Here are your calculated chart placements." if questions
                     else "Here are your calculated chart placements.", language,
                     "Abhi AI reading available nahi hai. Aapki kundali ki details yahan hain." if questions
                     else "Aapki kundali ki details yahan hain.",
                     "व्याख्या अभी उपलब्ध नहीं है। आपकी कुंडली की गणना यहाँ है।" if questions
                     else "आपकी कुंडली की गणना यहाँ है।")
    lines = [intro,
             f"Lahiri birth chart · {details['city']} · {details['timezone']}",
             f"Rashi: {chart['rashi']} · Lagna: {chart['lagna']} · Nakshatra: {chart['nakshatra']}"]
    lines.extend(f"{planet}: {p['rashi']} ({p['degree']:.4f}°)" for planet, p in chart["planets"].items())
    return "\n".join(lines)
