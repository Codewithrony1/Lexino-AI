"""Lahiri sidereal birth chart. All longitudes are measured from 0° Aries."""
import hashlib
import os
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import swisseph as swe

RASHIS = "Mesha Vrishabha Mithuna Karka Simha Kanya Tula Vrischika Dhanu Makara Kumbha Meena".split()
NAKSHATRAS = (
    "Ashwini|Bharani|Krittika|Rohini|Mrigashira|Ardra|Punarvasu|Pushya|Ashlesha|Magha|"
    "Purva Phalguni|Uttara Phalguni|Hasta|Chitra|Swati|Vishakha|Anuradha|Jyeshtha|Mula|"
    "Purva Ashadha|Uttara Ashadha|Shravana|Dhanishta|Shatabhisha|Purva Bhadrapada|"
    "Uttara Bhadrapada|Revati"
).split("|")
BODIES = {
    "Surya": swe.SUN, "Chandra": swe.MOON, "Mangal": swe.MARS, "Budh": swe.MERCURY,
    "Guru": swe.JUPITER, "Shukra": swe.VENUS, "Shani": swe.SATURN, "Rahu": swe.MEAN_NODE,
}
FILES = {
    # Light-time calculations can cross into 1799 at the lower UTC boundary.
    "sepl_12.se1": "4f7e31c95c0ad33161072a9d33b2ad20fc3db3069ef28f6455d877862bff3a6e",
    "sepl_18.se1": "9f057b316b1890a7f9340d0bf92db96edbab4939dbcc54762b62f6a70a059eb0",
    "semo_18.se1": "1ca07bd67c24374d77226180c20a4f9996cba013697894810518e7eb582ca4f7",
}

LOCK = Lock()


def ephemeris_path():
    root = Path(__file__).resolve().parents[1]
    return (root / (os.getenv("EPHE_PATH") or "ephe")).resolve()


def verify_file(path):
    try:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError as exc:
        raise RuntimeError(f"Missing or unreadable ephemeris: {path}") from exc
    if digest != FILES[path.name]:
        raise RuntimeError(f"SHA-256 mismatch: {path}")


def configure():
    root = ephemeris_path()
    override = os.getenv("SE_EPHE_PATH")
    if override and Path(override).resolve() != root:
        raise RuntimeError("SE_EPHE_PATH conflicts with EPHE_PATH")
    swe.set_ephe_path(str(root))
    swe.set_sid_mode(swe.SIDM_LAHIRI)


def longitude(jd, body):
    values, flags = swe.calc_ut(jd, body, swe.FLG_SWIEPH | swe.FLG_SIDEREAL)
    if not flags & swe.FLG_SWIEPH or flags & swe.FLG_MOSEPH:
        raise RuntimeError(f"Swiss Ephemeris required for body {body}, got flags {flags}")
    return values[0] % 360


def validate_ephemeris():
    with LOCK:
        for filename in FILES:
            verify_file(ephemeris_path() / filename)
        configure()
        for body in (swe.SUN, swe.MOON):
            longitude(2451545.0, body)


def julian_day(data):
    local = datetime.strptime(data["dob"] + " " + data["birth_time"], "%Y-%m-%d %H:%M")
    try:
        zone = ZoneInfo(data.get("timezone", "Asia/Kolkata"))
    except ZoneInfoNotFoundError as exc:
        raise ValueError("Unknown time zone") from exc
    instants = set()
    for fold in (0, 1):
        utc = local.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc)
        if utc.astimezone(zone).replace(tzinfo=None) == local:
            instants.add(utc)
    if len(instants) != 1:
        raise ValueError("Ambiguous or nonexistent local time")
    utc = instants.pop()
    if not 1800 <= utc.year < 2400:
        raise ValueError("Outside installed ephemeris range")
    return swe.julday(utc.year, utc.month, utc.day, utc.hour + utc.minute / 60 + utc.second / 3600)


def rashi(longitude):
    return RASHIS[int((longitude % 360) / 30)]


def calculate_prediction(data):
    jd = julian_day(data)
    lat, lon = float(data["lat"]), float(data["lon"])
    if not (-90 < lat < 90 and -180 <= lon <= 180):
        raise ValueError("Invalid coordinates")
    with LOCK:
        configure()
        try:
            asc = swe.houses(jd, lat, lon, b"P")[1][0]
        except swe.Error as exc:
            raise ValueError("Placidus unavailable at this latitude") from exc
        # houses() is tropical. Subtract the true Lahiri ayanamsa once.
        lagna = rashi(asc - swe.get_ayanamsa_ex_ut(jd, swe.FLG_SWIEPH)[1])
        positions = {name: longitude(jd, body) for name, body in BODIES.items()}
    positions["Ketu"] = (positions["Rahu"] + 180) % 360
    moon = positions["Chandra"]
    return {
        "name": data["name"], "rashi": rashi(moon), "lagna": lagna,
        "nakshatra": NAKSHATRAS[int(moon * 27 / 360)],
        "planets": {name: {"degree": value, "rashi": rashi(value)}
                    for name, value in positions.items()},
    }
