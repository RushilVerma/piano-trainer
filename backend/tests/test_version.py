import re

from backend.version import VERSION_FILE, get_version


def test_version_file_holds_a_semantic_version():
    assert re.fullmatch(r"\d+\.\d+\.\d+", VERSION_FILE.read_text().strip())
    assert get_version() == VERSION_FILE.read_text().strip()


def test_a_missing_or_empty_file_reads_as_dev(tmp_path):
    assert get_version(tmp_path / "nope") == "dev"
    empty = tmp_path / "VERSION"
    empty.write_text("\n")
    assert get_version(empty) == "dev"


def test_whitespace_around_the_version_is_ignored(tmp_path):
    f = tmp_path / "VERSION"
    f.write_text("  2.3.4\r\n")
    assert get_version(f) == "2.3.4"
