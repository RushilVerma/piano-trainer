"""Build the desktop-app download: PianoTrainer-windows-v<version>.zip.

  python -m desktop.build_zip            -> frontend/downloads/PianoTrainer-windows-v<version>.zip
  python -m desktop.build_zip out.zip    -> a path of your choice (nothing else is touched)

The version is the one in the VERSION file at the top of the repo: change it there for a new release.
The default build also rewrites frontend/config.js so the website's download button points at the new
zip, and deletes older zips from frontend/downloads/. Commit config.js and the zip together.

The zip is small (the app's own files plus setup scripts): PyTorch, Python and the models are
downloaded on the user's first start, by setup.ps1.
"""
from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = ROOT / "desktop"
DOWNLOADS = ROOT / "frontend" / "downloads"
CONFIG_JS = ROOT / "frontend" / "config.js"
VERSION_FILE = ROOT / "VERSION"
TOP = "PianoTrainer"  # the folder the zip unpacks into

# Files that make up the program (relative to ROOT), and what never goes in.
APP_DIRS = ["backend", "frontend"]
SKIP_DIRS = {"__pycache__", "cache", "models", "tests", "downloads"}
SKIP_FILES = {"_headers", "requirements-dev.txt"}
LAUNCHER_FILES = ["Start Piano Trainer.bat", "start.ps1", "setup.ps1", "README.txt"]
CRLF_SUFFIXES = {".bat", ".txt"}  # Windows Notepad and cmd are happiest with CRLF


def app_files() -> list[Path]:
    files = []
    for top in APP_DIRS:
        for path in sorted((ROOT / top).rglob("*")):
            rel = path.relative_to(ROOT)
            if not path.is_file() or SKIP_DIRS & set(rel.parts) or path.name in SKIP_FILES or path.suffix == ".pyc":
                continue
            files.append(path)
    return files


def read_version(path: Path = VERSION_FILE) -> str:
    version = path.read_text(encoding="utf-8").strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise SystemExit(f"{path}: expected a version like 1.2.3, found {version!r}")
    return version


def zip_name(version: str) -> str:
    return f"PianoTrainer-windows-v{version}.zip"


CONFIG_TEMPLATE = """// Settings for the website. Written by desktop/build_zip.py: bump VERSION and rebuild, do not edit by hand.
// To host the zip somewhere else (a GitHub release, for instance), put its full address in downloadUrl.
window.PIANO_CONFIG = {
  version: "%(version)s",
  downloadUrl: "downloads/%(name)s",
};
"""


def write_config(path: Path, version: str) -> None:
    path.write_text(CONFIG_TEMPLATE % {"version": version, "name": zip_name(version)}, encoding="utf-8", newline="\n")


def build(out: Path | None = None, *, version: str | None = None) -> Path:
    """Build the zip. With no `out`, it goes to frontend/downloads/ and the website config follows it."""
    version = version or read_version()
    default = out is None
    out = DOWNLOADS / zip_name(version) if default else Path(out)
    if default:
        write_config(CONFIG_JS, version)  # config.js is part of the zip's frontend folder, so first
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for name in LAUNCHER_FILES:
            path = DESKTOP / name
            data = path.read_bytes()
            if path.suffix == ".txt":
                data = f"Version {version}\n\n".encode("ascii") + data
            if path.suffix in CRLF_SUFFIXES:
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            z.writestr(f"{TOP}/{name}", data)
        z.writestr(f"{TOP}/app/VERSION", f"{version}\n")
        for path in app_files():
            z.write(path, f"{TOP}/app/{path.relative_to(ROOT).as_posix()}")
    tmp.replace(out)
    if default:
        for old in DOWNLOADS.glob("PianoTrainer-windows*.zip"):
            if old != out:
                old.unlink()
    return out


if __name__ == "__main__":
    target = build(Path(sys.argv[1]) if len(sys.argv) > 1 else None)
    print(f"{target} ({target.stat().st_size / 1024:.0f} KB)")
