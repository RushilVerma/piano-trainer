"""Tests for the search and job endpoints. Download and transcription are replaced by fakes."""
import inspect
import time

import pytest
from fastapi.testclient import TestClient

from backend import app as app_mod
from backend import jobs
from backend import transcribe as tx
from backend import youtube as yt

VID = "dQw4w9WgXcQ"
client = TestClient(app_mod.app)
REAL_TRANSCRIBE = tx.transcribe_file  # the fixture below swaps tx.transcribe_file for a fake


@pytest.fixture(autouse=True)
def fakes(monkeypatch, tmp_path):
    midi = tmp_path / "song.mid"
    midi.write_bytes(b"MThd")
    state = {"error": None}

    def download(video_id, on_progress=None, cancelled=lambda: False):
        if state["error"]:
            raise yt.YoutubeError(state["error"], 502)
        on_progress and on_progress(1.0)
        (tmp_path / "a.flac").write_bytes(b"audio")
        return tmp_path / "a.flac", "A Song"

    monkeypatch.setattr(yt, "download_audio", download)
    monkeypatch.setattr(tx, "transcribe_file", lambda src, separate, engine: (midi, "transkun"))
    monkeypatch.setattr(tx, "engine_status", lambda: {"auto": True, "transkun": True, "bytedance": True,
                                                      "cover_full": True, "demucs": True})
    jobs._jobs.clear()
    return state


def wait_done(job_id):
    for _ in range(100):
        v = client.get(f"/api/jobs/{job_id}").json()
        if v["stage"] in ("done", "error", "cancelled"):
            return v
        time.sleep(0.02)
    raise AssertionError("job never finished")


def test_search_passes_instrument(monkeypatch):
    seen = {}
    monkeypatch.setattr(yt, "search", lambda q, instrument: seen.update(q=q, i=instrument) or {"query": "x", "results": []})
    assert client.get("/api/search", params={"q": "song", "instrument": "keyboard"}).status_code == 200
    assert seen == {"q": "song", "i": "keyboard"}


def test_search_errors_use_their_status(monkeypatch):
    def boom(q, instrument):
        raise yt.YoutubeError("YouTube search failed: x", 502)
    monkeypatch.setattr(yt, "search", boom)
    assert client.get("/api/search", params={"q": "song"}).status_code == 502
    assert client.get("/api/search", params={"q": ""}).status_code in (400, 502)


def test_job_runs_and_serves_midi():
    r = client.post("/api/jobs", json={"video_id": VID})
    assert r.status_code == 200
    done = wait_done(r.json()["id"])
    assert done["stage"] == "done" and done["title"] == "A Song" and done["engine"] == "transkun"
    m = client.get(f"/api/jobs/{done['id']}/midi")
    assert m.status_code == 200 and m.content == b"MThd" and m.headers["x-engine"] == "transkun"


def test_transkun_is_the_default_engine():
    assert tx.DEFAULT_ENGINE == "transkun"
    job = client.post("/api/jobs", json={"video_id": VID}).json()  # no engine given
    assert jobs.get(job["id"]).engine == "transkun"
    assert inspect.signature(REAL_TRANSCRIBE).parameters["engine"].default == "transkun"


def test_midi_before_done_is_409():
    job = jobs.Job("abc", VID, "auto", False)
    jobs._jobs["abc"] = job
    assert client.get("/api/jobs/abc/midi").status_code == 409


def test_download_error_is_reported(fakes):
    fakes["error"] = "Download failed: blocked"
    done = wait_done(client.post("/api/jobs", json={"video_id": VID}).json()["id"])
    assert done["stage"] == "error" and "blocked" in done["error"]
    assert done["failed_at"] == "downloading"


def test_bad_requests():
    assert client.post("/api/jobs", json={"video_id": "nope"}).status_code == 400
    assert client.post("/api/jobs", json={"video_id": VID, "engine": "magic"}).status_code == 400
    assert client.get("/api/jobs/missing").status_code == 404


def test_cancel_marks_job_and_drops_result():
    job = jobs.Job("c1", VID, "auto", False, stage="transcribing")
    jobs._jobs["c1"] = job
    assert client.delete("/api/jobs/c1").json()["stage"] == "cancelled"
    assert job.cancel.is_set()


def test_old_jobs_are_forgotten(monkeypatch):
    monkeypatch.setattr(jobs, "MAX_JOBS", 2)
    ids = [jobs.start(VID, run_in_thread=False).id for _ in range(3)]
    assert jobs.get(ids[0]) is None and jobs.get(ids[2]) is not None


def wait_until(check):
    for _ in range(100):
        if check():
            return True
        time.sleep(0.02)
    return False


def test_health_and_auth_stub():
    assert client.get("/health").json() == {"ok": True}
    assert client.get("/api/auth").json() == {"ok": True, "required": False}


def test_upload_job_transcribes_and_removes_the_upload(monkeypatch, tmp_path):
    seen = {}

    def transcribe(src, separate, engine):
        seen["existed"] = src.exists()
        seen["name"] = src.name
        return tmp_path / "song.mid", "transkun"

    monkeypatch.setattr(tx, "transcribe_file", transcribe)
    r = client.post("/api/jobs/file", files={"file": ("My Song.mp3", b"audio bytes")}, data={"engine": "transkun"})
    assert r.status_code == 200
    done = wait_done(r.json()["id"])
    assert done["stage"] == "done" and done["title"] == "My Song.mp3" and done["engine"] == "transkun"
    assert seen == {"existed": True, "name": "upload.mp3"}
    assert client.get(f"/api/jobs/{done['id']}/midi").status_code == 200
    job = jobs.get(done["id"])
    assert wait_until(lambda: not job.workdir.exists()), "the uploaded file should be deleted afterwards"


def test_upload_job_validates_and_limits_size(monkeypatch):
    assert client.post("/api/jobs/file", files={"file": ("a.mp3", b"x")}, data={"engine": "magic"}).status_code == 400
    monkeypatch.setattr(app_mod, "MAX_UPLOAD", 3)
    r = client.post("/api/jobs/file", files={"file": ("a.mp3", b"too long for the limit")})
    assert r.status_code == 413 and "MB max" in r.json()["detail"]
    assert not jobs._jobs


def test_busy_server_says_429(monkeypatch):
    monkeypatch.setenv("PIANO_MAX_ACTIVE_JOBS", "1")
    jobs._jobs["busy"] = jobs.Job("busy", VID, "auto", False, stage="transcribing")
    assert client.post("/api/jobs", json={"video_id": VID}).status_code == 429
    r = client.post("/api/jobs/file", files={"file": ("a.mp3", b"x")})
    assert r.status_code == 429 and "already being processed" in r.json()["detail"]
    jobs._jobs["busy"].stage = "done"  # a finished song no longer counts
    assert client.post("/api/jobs", json={"video_id": VID}).status_code == 200


def test_downloaded_audio_is_deleted_when_asked(monkeypatch, tmp_path):
    monkeypatch.setenv("PIANO_KEEP_AUDIO", "0")
    done = wait_done(client.post("/api/jobs", json={"video_id": VID}).json()["id"])
    assert done["stage"] == "done"
    assert wait_until(lambda: not (tmp_path / "a.flac").exists())


def test_downloaded_audio_is_kept_by_default(tmp_path):
    done = wait_done(client.post("/api/jobs", json={"video_id": VID}).json()["id"])
    assert done["stage"] == "done" and (tmp_path / "a.flac").exists()
