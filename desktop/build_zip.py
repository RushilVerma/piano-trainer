"""Build the desktop-app download: PianoTrainer-windows.zip.

  python -m desktop.build_zip            -> frontend/downloads/PianoTrainer-windows.zip
  python -m desktop.build_zip out.zip    -> a path of your choice

The zip is small (the app's own files plus setup scripts): PyTorch, Python and the models are
downloaded on the user's first start, by setup.ps1. Putting the zip in frontend/downloads/ means the
website folder you upload to Cloudflare already contains it.
"""
from __future__ import annotations

import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = ROOT / "desktop"
DEFAULT_OUT = ROOT / "frontend" / "downloads" / "PianoTrainer-windows.zip"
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


def build(out: Path | None = None) -> Path:
    out = Path(out) if out else DEFAULT_OUT
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for name in LAUNCHER_FILES:
            path = DESKTOP / name
            data = path.read_bytes()
            if path.suffix in CRLF_SUFFIXES:
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            z.writestr(f"{TOP}/{name}", data)
        for path in app_files():
            z.write(path, f"{TOP}/app/{path.relative_to(ROOT).as_posix()}")
    tmp.replace(out)
    return out


if __name__ == "__main__":
    target = build(Path(sys.argv[1]) if len(sys.argv) > 1 else None)
    print(f"{target} ({target.stat().st_size / 1024:.0f} KB)")
