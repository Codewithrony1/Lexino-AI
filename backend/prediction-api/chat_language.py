"""Reply preferences and localized conversation prompts."""
import re

from identity_policy import POLICY, safe_answer
from provider_manager import generate


LANGUAGE_REQUEST = re.compile(
    r"^(?:(?:(?:please|can you|could you)\s+)?(?:talk|speak|reply|respond|answer|continue|write)(?:\s+to me)?\s+(?:in|using)\s+"
    r"|(?:switch|change)(?: language)? to\s+)([^\W\d_]+(?:[ -][^\W\d_]+){0,2})[.!?。]?$",
    re.I,
)
LANGUAGE_NAMES = {
    "english": "English", "hindi": "Hindi", "हिंदी": "Hindi", "हिन्दी": "Hindi",
    "hinglish": "Hinglish", "spanish": "Spanish", "español": "Spanish",
    "french": "French", "français": "French", "tamil": "Tamil", "தமிழ்": "Tamil",
    "marathi": "Marathi", "मराठी": "Marathi", "bengali": "Bengali", "বাংলা": "Bengali",
    "urdu": "Urdu", "اردو": "Urdu", "japanese": "Japanese", "日本語": "Japanese",
    "telugu": "Telugu", "తెలుగు": "Telugu", "gujarati": "Gujarati", "ગુજરાતી": "Gujarati",
}


def language_request(message):
    text = message.strip().rstrip(".!?।")
    text = re.sub(r"(?:,?\s+please)$", "", text, flags=re.I)
    match = LANGUAGE_REQUEST.fullmatch(text)
    if match:
        name = match[1].casefold()
        return LANGUAGE_NAMES.get(name, name.title())
    suffix = re.fullmatch(r"(.+?)\s+(?:mein|me|में)(?:\s+(?:bolo|batao|बताओ))?", text, re.I)
    name = suffix[1] if suffix else text
    return LANGUAGE_NAMES.get(name.casefold())


PROMPTS = {
    "check_in": (
        "Main theek hoon! Aap kaise hain?",
        "I'm doing well, thanks for asking! How are you?",
        "मैं ठीक हूँ, पूछने के लिए धन्यवाद! आप कैसे हैं?",
    ),
    "thanks": (
        "Koi baat nahi!",
        "You're welcome!",
        "कोई बात नहीं!",
    ),
    "acknowledge": (
        "Theek hai. Jab chahein, baat aage badha sakte hain.",
        "Sounds good. We can keep going whenever you're ready.",
        "ठीक है। जब आप चाहें, हम बात आगे बढ़ा सकते हैं।",
    ),
    "goodbye": (
        "Phir milte hain. Apna khayal rakhiye!",
        "See you later. Take care!",
        "फिर मिलेंगे। अपना ख्याल रखें!",
    ),
    "greeting": (
        "Hey! Aaj kis baare mein baat karein?",
        "Hi! What would you like to talk about?",
        "नमस्ते! आप किस बारे में बात करना चाहेंगे?",
    ),
    "date": (
        "Aapki date of birth kya hai? DD/MM/YYYY mein likhiye.",
        "What's your date of birth? Use DD/MM/YYYY.",
        "आपकी जन्मतिथि क्या है? DD/MM/YYYY में लिखें।",
    ),
    "time": (
        "Aapka janm kitne baje hua tha? Local time likhiye, jaise 5:30 PM.",
        "What time were you born? Enter the local time, such as 5:30 PM.",
        "आपका जन्म कितने बजे हुआ था? स्थानीय समय लिखें, जैसे शाम 5:30 बजे।",
    ),
    "place": (
        "Aapka janm kis shehar mein hua tha? Jaise Mumbai, IN.",
        "Which city and country were you born in? For example, Mumbai, IN.",
        "आपका जन्म किस शहर और देश में हुआ था? जैसे Mumbai, IN।",
    ),
    "unknown_time": (
        "Birth time ke bina Lagna reliable nahi hoga. Main general concepts samjha sakta hoon.",
        "A reliable Lagna needs a birth time. I can still explain general concepts.",
        "विश्वसनीय लग्न के लिए जन्म का समय चाहिए। मैं सामान्य अवधारणाएँ समझा सकता हूँ।",
    ),
    "unsupported": (
        "Predict LAIs can't verify that calculation yet. Main concept samjha sakta hoon.",
        "Predict LAIs can't verify that calculation yet. I can explain the concept or calculate your Lagna, Rashi and Nakshatra.",
        "मैं अभी इस गणना की पुष्टि नहीं कर सकता। मैं अवधारणा समझा सकता हूँ या आपका लग्न, राशि और नक्षत्र निकाल सकता हूँ।",
    ),
    "retry": (
        "Abhi jawab nahi mil paaya. Thodi der baad phir poochhiye.",
        "I couldn't answer that right now. Please try again in a moment.",
        "अभी जवाब नहीं मिल पाया। कृपया थोड़ी देर बाद फिर पूछें।",
    ),
}


def localize(english, language, hinglish=None, hindi=None):
    if language in (None, "Hinglish"):
        return hinglish or english
    if language == "English":
        return english
    if language == "Hindi" and hindi:
        return hindi
    return generate(
        POLICY + "\nTranslate the message to the requested language. Preserve its meaning and public name. Return JSON with answer only.",
        {"language": language, "message": english},
        lambda output: output["answer"].strip() if safe_answer(output.get("answer")) else None,
    ) or english


def prompt(name, language):
    hinglish, english, hindi = PROMPTS[name]
    return localize(english, language, hinglish, hindi)
