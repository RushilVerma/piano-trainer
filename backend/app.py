"""Web server: serves the falling-notes UI and an audio -> MIDI endpoint.

Run from the piano-trainer folder:
  .venv\\Scripts\\python -m uvicorn backend.app:app --port 8000
then open http://localhost:8000
"""
from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import jobs
from . import transcribe as tx
from . import youtube as yt

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
# PIANO_MAX_UPLOAD_MB: the cloud sets it below Cloudflare's request size limit.
MAX_UPLOAD = int(os.environ.get("PIANO_MAX_UPLOAD_MB", "200")) * 1024 * 1024

app = FastAPI(title="Piano Trainer")


@app.middleware("http")
async def revalidate(request, call_next):
    # Without this, browsers may keep running old JS after the app is updated.
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.get("/health")
def health():
    """Cheap readiness check (the Cloudflare Worker polls it while the container starts)."""
    return {"ok": True}


@app.get("/api/auth")
def auth():
    # Locally there is no password. In the cloud the Worker answers this itself and checks the token.
    return {"ok": True, "required": False}


@app.get("/api/status")
def status():
    info = tx.engine_status()
    try:
        info["device"] = tx.device()
    except ImportError:
        info["device"] = None
    return info


@app.post("/api/transcribe")
def transcribe(
    file: UploadFile = File(...),
    separate: bool = Form(False),
    engine: str = Form(tx.DEFAULT_ENGINE),
):
    # Plain `def`: FastAPI runs it in a worker thread, so the long model run
    # does not block the server.
    if engine not in tx.ENGINES:
        raise HTTPException(400, f"engine must be one of {tx.ENGINES}")
    if not tx.engine_status().get(engine):
        raise HTTPException(400, f"engine {engine!r} is not installed on the server")
    if separate and not tx.engine_status()["demucs"]:
        raise HTTPException(400, "Demucs is not installed on the server")

    suffix = Path(file.filename or "audio").suffix or ".wav"
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / f"upload{suffix}"
        with open(src, "wb") as f:
            shutil.copyfileobj(file.file, f)
        if src.stat().st_size > MAX_UPLOAD:
            raise HTTPException(413, f"file too large ({MAX_UPLOAD // 2**20} MB max)")
        try:
            midi, used = tx.transcribe_file(src, separate=separate, engine=engine)
        except Exception as e:  # surface model/audio errors to the UI
            raise HTTPException(500, f"{type(e).__name__}: {e}") from e

    name = Path(file.filename or "song").stem + ".mid"
    return FileResponse(midi, media_type="audio/midi", filename=name, headers={"X-Engine": used})


@app.get("/api/search")
def search(q: str = "", instrument: str = "piano"):
    # The query sent to YouTube is the user's words plus the instrument, e.g. "song piano".
    try:
        return yt.search(q, instrument)
    except yt.YoutubeError as e:
        raise HTTPException(e.status, str(e)) from e


class JobRequest(BaseModel):
    video_id: str
    engine: str = tx.DEFAULT_ENGINE
    separate: bool = False


@app.post("/api/jobs")
def start_job(req: JobRequest):
    if not yt.VIDEO_ID.match(req.video_id):
        raise HTTPException(400, "That is not a YouTube video id.")
    if req.engine not in tx.ENGINES:
        raise HTTPException(400, f"engine must be one of {tx.ENGINES}")
    if not tx.engine_status().get(req.engine):
        raise HTTPException(400, f"engine {req.engine!r} is not installed on the server")
    if req.separate and not tx.engine_status()["demucs"]:
        raise HTTPException(400, "Demucs is not installed on the server")
    try:
        return jobs.start(req.video_id, req.engine, req.separate).view()
    except jobs.Busy as e:
        raise HTTPException(429, str(e)) from e


@app.post("/api/jobs/file")
def start_file_job(file: UploadFile = File(...), separate: bool = Form(False), engine: str = Form(tx.DEFAULT_ENGINE)):
    """Transcribe an uploaded file as a job the browser polls, like a YouTube song.

    (/api/transcribe does the same in one long request, which Cloudflare cuts off after 100 s.)
    """
    if engine not in tx.ENGINES:
        raise HTTPException(400, f"engine must be one of {tx.ENGINES}")
    if not tx.engine_status().get(engine):
        raise HTTPException(400, f"engine {engine!r} is not installed on the server")
    if separate and not tx.engine_status()["demucs"]:
        raise HTTPException(400, "Demucs is not installed on the server")

    workdir = Path(tempfile.mkdtemp(prefix="upload-"))
    try:
        src = workdir / f"upload{Path(file.filename or 'audio').suffix or '.wav'}"
        with open(src, "wb") as f:
            shutil.copyfileobj(file.file, f)
        if src.stat().st_size > MAX_UPLOAD:
            raise HTTPException(413, f"file too large ({MAX_UPLOAD // 2**20} MB max)")
        return jobs.start(engine=engine, separate=separate, source=src, title=file.filename or "song", workdir=workdir).view()
    except BaseException as e:  # the job removes the folder itself once it has started
        shutil.rmtree(workdir, ignore_errors=True)
        if isinstance(e, jobs.Busy):
            raise HTTPException(429, str(e)) from e
        raise


def _job(job_id: str) -> jobs.Job:
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Unknown job (the server may have restarted).")
    return job


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    return _job(job_id).view()


@app.delete("/api/jobs/{job_id}")
def cancel_job(job_id: str):
    job = _job(job_id)
    jobs.cancel(job)
    return job.view()


@app.get("/api/jobs/{job_id}/midi")
def job_midi(job_id: str):
    job = _job(job_id)
    if job.stage != "done" or not job.midi:
        raise HTTPException(409, "The song is not ready yet.")
    return FileResponse(job.midi, media_type="audio/midi", filename=f"{job.title or job.video_id}.mid",
                        headers={"X-Engine": job.engine_used})


app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
