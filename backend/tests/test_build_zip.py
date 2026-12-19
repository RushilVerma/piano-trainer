"""The desktop download: what is in the zip, and what must not be."""
import zipfile

import pytest

from desktop import build_zip


@pytest.fixture(scope="module")
def names(tmp_path_factory):
    out = build_zip.build(tmp_path_factory.mktemp("zip") / "app.zip")
    with zipfile.ZipFile(out) as z:
        assert z.testzip() is None
        return set(z.namelist()), out


def test_launchers_and_app_are_in_the_zip(names):
    listing, _ = names
    for need in ["Start Piano Trainer.bat", "start.ps1", "setup.ps1", "README.txt",
                 "app/backend/app.py", "app/backend/transcribe.py", "app/backend/jobs.py", "app/backend/youtube.py",
                 "app/backend/prefetch_models.py", "app/backend/requirements.txt",
                 "app/frontend/index.html", "app/frontend/js/app.js", "app/frontend/style.css"]:
        assert f"PianoTrainer/{need}" in listing, need


def test_everything_unpacks_into_one_folder(names):
    assert all(n.startswith("PianoTrainer/") for n in names[0])


def test_big_private_or_useless_things_are_left_out(names):
    listing, out = names
    for n in listing:
        parts = n.split("/")
        assert not ({"cache", "models", "tests", "__pycache__", "downloads", ".venv", ".git"} & set(parts)), n
        assert not n.endswith((".pyc", ".pth", ".mid", ".flac", ".wav")), n
    assert "PianoTrainer/app/frontend/_headers" not in listing
    assert "PianoTrainer/app/backend/requirements-dev.txt" not in listing
    assert out.stat().st_size < 3 * 1024 * 1024, "the download should stay small: models and PyTorch install on first start"


def test_batch_file_and_readme_use_windows_line_endings(names):
    _, out = names
    with zipfile.ZipFile(out) as z:
        for name in ["Start Piano Trainer.bat", "README.txt"]:
            data = z.read(f"PianoTrainer/{name}")
            assert b"\r\n" in data and b"\n" not in data.replace(b"\r\n", b""), name


def test_scripts_are_plain_ascii(names):
    """Windows PowerShell 5.1 reads a script without a byte-order mark as ANSI: non-ASCII text would be garbled."""
    _, out = names
    with zipfile.ZipFile(out) as z:
        for name in ["start.ps1", "setup.ps1", "Start Piano Trainer.bat"]:
            z.read(f"PianoTrainer/{name}").decode("ascii")


def test_building_twice_replaces_the_file(tmp_path):
    target = tmp_path / "x.zip"
    build_zip.build(target)
    first = target.stat().st_size
    build_zip.build(target)
    assert target.stat().st_size == first and not list(tmp_path.glob("*.part"))
