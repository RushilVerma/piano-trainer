"""YouTube search and audio download, using yt-dlp.

yt-dlp breaks whenever YouTube changes; `pip install -U yt-dlp` usually fixes it.
Audio is converted with the ffmpeg that the `imageio-ffmpeg` package bundles, so
nothing needs to be on PATH.
"""
from __future__ import annotations

import os
import re
import shutil
import time
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parent
AUDIO_DIR = ROOT / "cache" / "yt"
MAX_DURATION = 15 * 60  # seconds; longer videos are refused
SEARCH_LIMIT = 8
VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
URL = re.compile(r"^https?://", re.I)
ANSI = re.compile(r"\x1b?\[[0-9;]*m")  # yt-dlp colours its errors; the escape byte may already be gone
DOWNLOAD_ATTEMPTS = 3  # YouTube sometimes answers 403 for one attempt and not the next
RETRY_DELAY = 1.5  # seconds, times the attempt number


class YoutubeError(Exception):
    """A problem to show the user as is (bad id, too long, YouTube refused).

    `status` is the HTTP code if it reaches the API: 400 for bad input, 502 when YouTube failed.
    """

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Cancelled(Exception):
    """The user cancelled the download."""


def clean_error(error: object) -> str:
    return ANSI.sub("", str(error)).strip()


def _js_runtimes() -> dict:
    """YouTube needs a JavaScript runtime to be extracted reliably; without one, 403s are common.

    yt-dlp only looks for deno by default, so hand it node (or bun) if that is what is installed.
    """
    for name in ("deno", "node", "bun"):
        if path := shutil.which(name):
            return {name: {"path": path}}
    return {}


def _cookie_file() -> str | None:
    """YT_COOKIES holds the text of a cookies.txt; yt-dlp wants a file, so write it out once."""
    text = os.environ.get("YT_COOKIES", "").strip()
    if not text:
        return None
    path = ROOT / "cache" / "yt_cookies.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists() or path.read_text(encoding="utf-8") != text:
        path.write_text(text, encoding="utf-8")
    return str(path)


def _base_opts() -> dict:
    """Options for every yt-dlp call.

    Cloud servers are often blocked by YouTube ("confirm you're not a bot"). Two optional settings help:
    YT_PROXY (a proxy URL, such as a residential one) and YT_COOKIES (the text of a cookies.txt).
    """
    base = {"quiet": True, "no_warnings": True, "noprogress": True, "noplaylist": True}
    if runtimes := _js_runtimes():
        base["js_runtimes"] = runtimes
    if proxy := os.environ.get("YT_PROXY", "").strip():
        base["proxy"] = proxy
    if cookies := _cookie_file():
        base["cookiefile"] = cookies
    return base


def _ydl(opts: dict):
    """Build a YoutubeDL. A function of its own so tests can replace it."""
    import yt_dlp

    return yt_dlp.YoutubeDL({**_base_opts(), **opts})


def _ffmpeg() -> str | None:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        return None


def build_query(text: str, instrument: str) -> str:
    """What is sent to YouTube: the user's words plus the instrument, e.g. "song piano".

    A pasted link is used as is.
    """
    text, instrument = text.strip(), instrument.strip()
    if not text or URL.match(text):
        return text
    return f"{text} {instrument}".strip()


def _item(entry: dict) -> dict | None:
    vid = entry.get("id") or ""
    if not VIDEO_ID.match(vid):  # skips channels and playlists in the results
        return None
    return {
        "id": vid,
        "title": entry.get("title") or vid,
        "channel": entry.get("channel") or entry.get("uploader") or "",
        "duration": entry.get("duration"),
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
    }


def search(text: str, instrument: str = "piano", limit: int = SEARCH_LIMIT) -> dict:
    """Returns {"query": what was searched, "results": [{id, title, channel, duration, thumbnail}]}."""
    query = build_query(text, instrument)
    if not query:
        raise YoutubeError("Type a song name to search for.")
    try:
        if URL.match(query):
            with _ydl({"extract_flat": True}) as ydl:
                entries = [ydl.extract_info(query, download=False)]
        else:
            with _ydl({"extract_flat": True}) as ydl:
                entries = ydl.extract_info(f"ytsearch{limit}:{query}", download=False).get("entries", [])
    except Exception as e:
        raise YoutubeError(f"YouTube search failed: {clean_error(e)}", 502) from e
    items = [i for i in map(_item, filter(None, entries)) if i]
    return {"query": query, "results": items}


def download_audio(
    video_id: str,
    on_progress: Callable[[float], None] | None = None,
    cancelled: Callable[[], bool] = lambda: False,
) -> tuple[Path, str]:
    """Download a video's audio as FLAC. Returns (file, title). Files are cached by video id.

    A failed download is tried again from scratch (new extraction, new stream URLs).
    """
    if not VIDEO_ID.match(video_id or ""):
        raise YoutubeError("That is not a YouTube video id.")
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    last: Exception | None = None
    for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
        try:
            return _download_once(video_id, on_progress, cancelled)
        except YoutubeError:
            raise
        except Cancelled:
            _remove_partials(video_id)
            raise
        except Exception as e:
            last = e
            if cancelled():
                _remove_partials(video_id)
                raise Cancelled() from e
            _remove_partials(video_id)
            if attempt < DOWNLOAD_ATTEMPTS:
                time.sleep(RETRY_DELAY * attempt)
    raise YoutubeError(
        f"Download failed after {DOWNLOAD_ATTEMPTS} tries: {clean_error(last)}. "
        "Try again, or update yt-dlp (pip install -U yt-dlp). "
        "If YouTube is blocking this server, upload the audio file instead.", 502)


def _remove_partials(video_id: str) -> None:
    """Delete half-downloaded files (anything but the finished .flac) left by a failed or cancelled try."""
    for part in AUDIO_DIR.glob(f"{video_id}.*"):
        if part.suffix != ".flac":
            part.unlink(missing_ok=True)


def _download_once(video_id: str, on_progress, cancelled) -> tuple[Path, str]:
    out = AUDIO_DIR / f"{video_id}.flac"

    def hook(d: dict) -> None:
        if cancelled():
            raise Cancelled()
        if d.get("status") == "downloading" and on_progress:
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            if total:
                on_progress(min(1.0, d["downloaded_bytes"] / total))

    opts = {
        "format": "bestaudio/best",
        "outtmpl": str(AUDIO_DIR / "%(id)s.%(ext)s"),
        "progress_hooks": [hook],
        "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "flac"}],
    }
    if ffmpeg := _ffmpeg():
        opts["ffmpeg_location"] = ffmpeg
    with _ydl(opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
        title = info.get("title") or video_id
        duration = info.get("duration") or 0
        if duration > MAX_DURATION:
            raise YoutubeError(f"That video is {duration // 60} min long; the limit is {MAX_DURATION // 60} min.")
        if out.exists():
            return out, title
        ydl.process_ie_result(info, download=True)
    if not out.exists():
        raise YoutubeError("Download finished but no audio file was produced (is ffmpeg working?).", 502)
    if on_progress:
        on_progress(1.0)
    return out, title
