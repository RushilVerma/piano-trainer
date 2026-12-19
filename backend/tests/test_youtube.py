"""Tests for search and download. yt-dlp is replaced by a fake: no network needed."""
import pytest

from backend import youtube as yt


class FakeYDL:
    """Stands in for yt_dlp.YoutubeDL. `calls` records what was asked for."""

    def __init__(self, info, calls, opts):
        self.info, self.calls, self.opts = info, calls, opts

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def extract_info(self, query, download=False):
        self.calls.append(("extract", query))
        if isinstance(self.info, Exception):
            raise self.info
        return self.info

    def process_ie_result(self, info, download=True):
        self.calls.append(("download", info["id"]))
        (yt.AUDIO_DIR / f"{info['id']}.flac").write_bytes(b"fake")
        for hook in self.opts["progress_hooks"]:
            hook({"status": "downloading", "downloaded_bytes": 50, "total_bytes": 100})


@pytest.fixture
def fake(monkeypatch, tmp_path):
    monkeypatch.setattr(yt, "AUDIO_DIR", tmp_path / "yt")
    state = {"info": {}, "calls": []}
    monkeypatch.setattr(yt, "_ydl", lambda opts: FakeYDL(state["info"], state["calls"], opts))
    return state


def test_build_query_adds_instrument():
    assert yt.build_query("  Blinding Lights ", "piano") == "Blinding Lights piano"
    assert yt.build_query("Blinding Lights", "") == "Blinding Lights"


def test_build_query_keeps_links_as_is():
    url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert yt.build_query(url, "piano") == url


def test_search_appends_instrument_and_maps_results(fake):
    fake["info"] = {"entries": [
        {"id": "dQw4w9WgXcQ", "title": "Song piano cover", "channel": "Ann", "duration": 200},
        {"id": "UCxxxxxxxxxxxxxxxxxxxxxx", "title": "a channel, not a video"},  # id is not 11 chars
        None,
    ]}
    out = yt.search("Song", "piano", limit=5)
    assert ("extract", "ytsearch5:Song piano") in fake["calls"]
    assert out["query"] == "Song piano"
    assert [r["id"] for r in out["results"]] == ["dQw4w9WgXcQ"]
    assert out["results"][0]["thumbnail"].endswith("/dQw4w9WgXcQ/mqdefault.jpg")


def test_search_empty_text_is_an_error(fake):
    with pytest.raises(yt.YoutubeError) as e:
        yt.search("   ")
    assert e.value.status == 400


def test_search_youtube_failure_is_502(fake):
    fake["info"] = RuntimeError("HTTP 429")
    with pytest.raises(yt.YoutubeError) as e:
        yt.search("song")
    assert e.value.status == 502 and "429" in str(e.value)


def test_download_rejects_bad_id(fake):
    with pytest.raises(yt.YoutubeError):
        yt.download_audio("../../etc/passwd")


def test_download_rejects_long_video(fake):
    fake["info"] = {"id": "dQw4w9WgXcQ", "title": "Long", "duration": yt.MAX_DURATION + 1}
    with pytest.raises(yt.YoutubeError, match="limit"):
        yt.download_audio("dQw4w9WgXcQ")
    assert ("download", "dQw4w9WgXcQ") not in fake["calls"]


def test_download_reports_progress_and_caches(fake):
    fake["info"] = {"id": "dQw4w9WgXcQ", "title": "Song", "duration": 200}
    seen = []
    path, title = yt.download_audio("dQw4w9WgXcQ", seen.append)
    assert path.name == "dQw4w9WgXcQ.flac" and title == "Song"
    assert seen[0] == 0.5 and seen[-1] == 1.0

    fake["calls"].clear()
    yt.download_audio("dQw4w9WgXcQ")  # second time: file exists, nothing downloaded
    assert not any(c[0] == "download" for c in fake["calls"])


def test_download_cancel_removes_partial_files(fake):
    fake["info"] = {"id": "dQw4w9WgXcQ", "title": "Song", "duration": 200}
    yt.AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    part = yt.AUDIO_DIR / "dQw4w9WgXcQ.webm.part"
    part.write_bytes(b"half")
    with pytest.raises(yt.Cancelled):
        yt.download_audio("dQw4w9WgXcQ", cancelled=lambda: True)
    assert not part.exists()


def test_clean_error_strips_colour_codes():
    assert yt.clean_error("\x1b[0;31mERROR:\x1b[0m HTTP Error 403: Forbidden") == "ERROR: HTTP Error 403: Forbidden"
    assert yt.clean_error("[0;31mERROR:[0m 403") == "ERROR: 403"  # when the escape byte was lost in a copy


def test_download_retries_then_succeeds(fake, monkeypatch):
    monkeypatch.setattr(yt, "RETRY_DELAY", 0)
    fake["info"] = {"id": "dQw4w9WgXcQ", "title": "Song", "duration": 200}
    real = FakeYDL.process_ie_result
    tries = []

    def flaky(self, info, download=True):
        tries.append(1)
        if len(tries) < 3:
            raise RuntimeError("HTTP Error 403: Forbidden")
        return real(self, info, download)

    monkeypatch.setattr(FakeYDL, "process_ie_result", flaky)
    path, _ = yt.download_audio("dQw4w9WgXcQ")
    assert len(tries) == 3 and path.exists()


def test_download_gives_up_with_a_clean_message(fake, monkeypatch):
    monkeypatch.setattr(yt, "RETRY_DELAY", 0)
    fake["info"] = {"id": "dQw4w9WgXcQ", "title": "Song", "duration": 200}

    def always_403(self, info, download=True):
        raise RuntimeError("\x1b[0;31mERROR:\x1b[0m HTTP Error 403: Forbidden")

    monkeypatch.setattr(FakeYDL, "process_ie_result", always_403)
    with pytest.raises(yt.YoutubeError) as e:
        yt.download_audio("dQw4w9WgXcQ")
    assert e.value.status == 502 and "after 3 tries" in str(e.value)
    assert "403" in str(e.value) and "\x1b" not in str(e.value) and "[0;31m" not in str(e.value)
    assert sum(c[0] == "extract" for c in fake["calls"]) == 3  # a fresh extraction each time


def test_a_too_long_video_is_not_retried(fake, monkeypatch):
    monkeypatch.setattr(yt, "RETRY_DELAY", 0)
    fake["info"] = {"id": "dQw4w9WgXcQ", "title": "Long", "duration": yt.MAX_DURATION + 1}
    with pytest.raises(yt.YoutubeError):
        yt.download_audio("dQw4w9WgXcQ")
    assert sum(c[0] == "extract" for c in fake["calls"]) == 1


def test_js_runtime_is_passed_when_one_is_installed(monkeypatch):
    monkeypatch.setattr(yt.shutil, "which", lambda name: "/bin/node" if name == "node" else None)
    assert yt._js_runtimes() == {"node": {"path": "/bin/node"}}
    monkeypatch.setattr(yt.shutil, "which", lambda name: None)
    assert yt._js_runtimes() == {}


def test_proxy_and_cookies_come_from_the_environment(monkeypatch, tmp_path):
    monkeypatch.setattr(yt, "ROOT", tmp_path)
    monkeypatch.delenv("YT_PROXY", raising=False)
    monkeypatch.delenv("YT_COOKIES", raising=False)
    plain = yt._base_opts()
    assert "proxy" not in plain and "cookiefile" not in plain

    monkeypatch.setenv("YT_PROXY", " http://user:pw@proxy.example:8080 ")
    monkeypatch.setenv("YT_COOKIES", "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tX\tY\n")
    opts = yt._base_opts()
    assert opts["proxy"] == "http://user:pw@proxy.example:8080"
    assert open(opts["cookiefile"], encoding="utf-8").read().startswith("# Netscape HTTP Cookie File")
