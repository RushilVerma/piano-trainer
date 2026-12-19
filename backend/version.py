"""The app's version, from the VERSION file at the top of the app folder (one level above backend/).

The same file is shipped in the desktop zip as app/VERSION, so a source checkout and an installed copy
read it from the same place. "dev" means the file is missing."""
from pathlib import Path

VERSION_FILE = Path(__file__).resolve().parent.parent / "VERSION"


def get_version(path: Path = VERSION_FILE) -> str:
    try:
        text = path.read_text(encoding="utf-8").strip()
    except OSError:
        return "dev"
    return text or "dev"
