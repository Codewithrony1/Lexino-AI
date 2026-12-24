"""Prepare the verified Swiss Ephemeris build assets before starting Uvicorn."""
import hashlib
from tempfile import NamedTemporaryFile
from pathlib import Path
from urllib.request import urlopen

from dotenv import load_dotenv
from jyotish.calculator import FILES, ephemeris_path, validate_ephemeris, verify_file

REVISION = "bab4682a1822be3c107b0d671aeabd0f1d832dc6"
SOURCE = f"https://raw.githubusercontent.com/aloistr/swisseph/{REVISION}/ephe/"


def prepare():
    root = ephemeris_path()
    root.mkdir(parents=True, exist_ok=True)
    for name, expected in FILES.items():
        target = root / name
        try:
            verify_file(target)
        except RuntimeError:
            with urlopen(SOURCE + name, timeout=30) as response:
                data = response.read(2_000_000)
            if hashlib.sha256(data).hexdigest() != expected:
                raise RuntimeError(f"Rejected download: SHA-256 mismatch for {name}")
            with NamedTemporaryFile(dir=root, delete=False) as tmp:
                tmp.write(data)
            try:
                Path(tmp.name).replace(target)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
        print(f"{name} SHA-256 verified {expected}")
    validate_ephemeris()


if __name__ == "__main__":
    load_dotenv()
    prepare()
