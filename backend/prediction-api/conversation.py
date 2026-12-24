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
    if IDENTITY_QUERY.search(messages[-1]):
        return IDENTITY
    if context is None:
        context = {}
    details = context.setdefault("details", {"name": "You"})
    questions = context.get("questions", []).copy()
    unknown_time = context.get("unknown_time", False)
    for message in messages:
        text = message.strip()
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
            if not date and not clock and text and (
                ("lat" in details and bool(questions)) or
                len(text.split()) >= 3 or re.search(r"\b(kundali|kundli|lagna|rashi|nakshatra|rahu|ketu|numerology|mahadasha|career|love|partner|marriage|finance|job|shaadi|paisa|kab|kaise|kyun|aur|batao|business|pyaar|paise|samjhao)\b", text, re.I)
            ):
                questions.append(text[:400])
    intent = route(questions)
    if len(questions) > 6:
        questions = [questions[intent.anchor], *questions[-5:]] if intent.anchor < len(questions)-5 else questions[-6:]
    context.update(questions=questions, topic=intent.topic, unknown_time=unknown_time)
    if context.get("cache", {}).get("profile") != details:
        context.pop("cache", None)

    def explain(chart):
        previous = context.get("previous")
        answer = interpret(questions, chart, previous) if previous else interpret(questions, chart)
        if answer:
            context["previous"] = answer[:600]
        return answer

    if intent.kind == "unsupported":
        return ("Predict LAIs can't verify that calculation yet. "
                "I can explain the concept or check your Lagna, Rashi, Nakshatra and planetary signs.")
    if intent.kind == "general":
        return explain(None) or "Predict LAIs is temporarily unavailable. Please try again."
    if unknown_time:
        return "Birth time ke bina Lagna reliable nahi hoga. I can explain general concepts without a birth time."
    if not questions and len(details) == 1:
        return "Hey! Aaj kis baare mein baat karein? Career, pyaar, ya kuch aur jo aapke mann mein hai?"
    if "dob" not in details:
        topic = questions[-1].lower() if questions else ""
        intro = "Chaliye, aapki kundali dekhte hain."
        if re.search(r"partner|shaadi|shadi|pyaar|love|relationship", topic):
            intro = "Exact date batana possible nahi hai, par aapki kundali se relationship ke kuch patterns samajh sakte hain."
        elif re.search(r"career|job|business|naukri", topic):
            intro = "Chaliye, dekhte hain ki aapke career ke liye kaun si directions explore karna useful ho sakta hai."
        return intro + " Aapki date of birth kya hai? DD/MM/YYYY mein likhiye."
    if "birth_time" not in details:
        return "Aapka janm kitne baje hua tha? Local time likhiye, jaise 5:30 PM."
    if "lat" not in details:
        return "Aapka janm kis shehar mein hua tha? City aur country code likh sakte hain, jaise Mumbai, IN."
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
            return (answer + f"\n\nRashi: {chart['rashi']} · Lagna: {chart['lagna']} · "
                    f"Nakshatra: {chart['nakshatra']}\nYeh traditional astrology ki reading hai. AI se galti ho sakti hai.")
    lines = ["Abhi AI reading available nahi hai. Aapki kundali ki details yahan hain." if questions else "Apni kundali ke baare mein aap kya poochna chahenge?",
             f"Lahiri birth chart · {details['city']} · {details['timezone']}",
             f"Rashi: {chart['rashi']} · Lagna: {chart['lagna']} · Nakshatra: {chart['nakshatra']}"]
    lines.extend(f"{planet}: {p['rashi']} ({p['degree']:.4f}°)" for planet, p in chart["planets"].items())
    return "\n".join(lines + ["Degrees 0° Mesha se maapi gayi hain. Astrology se future ki guarantee nahi milti."])
