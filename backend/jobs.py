"""Background jobs: download a YouTube song's audio, then transcribe it to MIDI.

The browser starts a job, then polls it for progress (stage, download share, time).
Jobs live in memory only; a server restart forgets them.
"""
from __future__ import annotations

import os
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from . import transcribe as tx
from . import youtube as yt

MAX_JOBS = 20  # finished jobs kept for the browser to collect
BUSY = ("queued", "downloading", "transcribing")


class Busy(Exception):
    """Too many songs are being processed at once."""


def max_active() -> int:
    """PIANO_MAX_ACTIVE_JOBS: how many songs may be processed at once (0 = no limit). The cloud sets this."""
    return int(os.environ.get("PIANO_MAX_ACTIVE_JOBS", "0") or 0)


def keep_audio() -> bool:
    """PIANO_KEEP_AUDIO=0 deletes downloaded audio after use (cloud disks are small)."""
    return os.environ.get("PIANO_KEEP_AUDIO", "1") != "0"


@dataclass
class Job:
    id: str
    video_id: str
    engine: str
    separate: bool
    stage: str = "queued"  # queued, downloading, transcribing, done, error, cancelled
    title: str = ""
    download: float = 0.0  # 0..1
    error: str = ""
    failed_at: str = ""  # the stage that was running when it failed
    midi: Path | None = None
    engine_used: str = ""
    started: float = field(default_factory=time.monotonic)
    cancel: threading.Event = field(default_factory=threading.Event)
    source: Path | None = None  # an uploaded file to transcribe instead of downloading a video
    workdir: Path | None = None  # folder holding that upload; removed when the job ends

    def view(self) -> dict:
        return {
            "id": self.id, "stage": self.stage, "title": self.title, "download": round(self.download, 3),
            "error": self.error, "failed_at": self.failed_at, "engine": self.engine_used, "elapsed": round(time.monotonic() - self.started, 1),
        }


_jobs: dict[str, Job] = {}
_lock = threading.Lock()


def get(job_id: str) -> Job | None:
    return _jobs.get(job_id)


def start(video_id: str = "", engine: str = "auto", separate: bool = False, *, source: Path | None = None,
          title: str = "", workdir: Path | None = None, run_in_thread: bool = True) -> Job:
    job = Job(uuid.uuid4().hex[:12], video_id, engine, separate, title=title, source=source, workdir=workdir)
    with _lock:
        limit = max_active()
        if limit and sum(j.stage in BUSY for j in _jobs.values()) >= limit:
            raise Busy(f"{limit} songs are already being processed. Try again in a few minutes.")
        while len(_jobs) >= MAX_JOBS:
            _jobs.pop(next(iter(_jobs)))
        _jobs[job.id] = job
    if run_in_thread:
        threading.Thread(target=run, args=(job,), daemon=True).start()
    else:
        run(job)
    return job


def cancel(job: Job) -> None:
    job.cancel.set()
    if job.stage not in ("done", "error"):
        job.stage = "cancelled"


def run(job: Job) -> None:
    src = job.source
    try:
        if src is None:
            job.stage = "downloading"
            src, job.title = yt.download_audio(job.video_id, lambda p: setattr(job, "download", p), job.cancel.is_set)
        job.download = 1.0
        if job.cancel.is_set():
            return
        job.stage = "transcribing"
        midi, used = tx.transcribe_file(src, separate=job.separate, engine=job.engine)
        if job.cancel.is_set():  # a model run cannot be interrupted; its result is dropped
            return
        job.midi, job.engine_used, job.stage = midi, used, "done"
    except yt.Cancelled:
        job.stage = "cancelled"
    except Exception as e:  # shown to the user on the loading page
        job.error = str(e) if isinstance(e, yt.YoutubeError) else f"{type(e).__name__}: {yt.clean_error(e)}"
        job.failed_at, job.stage = job.stage, "error"
    finally:
        if job.workdir:
            shutil.rmtree(job.workdir, ignore_errors=True)
        elif src and job.source is None and not keep_audio():
            src.unlink(missing_ok=True)
