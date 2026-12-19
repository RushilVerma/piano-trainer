"""YouTube search and audio download, using yt-dlp.

yt-dlp breaks whenever YouTube changes; `pip install -U yt-dlp` usually fixes it.
Audio is converted with the ffmpeg that the `imageio-ffmpeg` package bundles, so
nothing needs to be on PATH.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parent
AUDIO_DIR = ROOT / "cache" / "yt"
MAX_DURATION = 15 * 60  # seconds; longer videos are refused
SEARCH_LIMIT = 8
VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
URL = re.compile(r"^https?://", re.I)


class YoutubeError(Exception):
    """A problem to show the user as is (bad id, too long, YouTube refused).

    `status` is the HTTP code if it reaches the API: 400 for bad input, 502 when YouTube failed.
    """

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Cancelled(Exception):
    """The user cancelled the download."""


def _ydl(opts: dict):
    """Build a YoutubeDL. A function of its own so tests can replace it."""
    import yt_dlp

    return yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "noplaylist": True, **opts})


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
        raise YoutubeError(f"YouTube search failed: {e}", 502) from e
    items = [i for i in map(_item, filter(None, entries)) if i]
    return {"query": query, "results": items}


def download_audio(
    video_id: str,
    on_progress: Callable[[float], None] | None = None,
    cancelled: Callable[[], bool] = lambda: False,
) -> tuple[Path, str]:
    """Download a video's audio as FLAC. Returns (file, title). Files are cached by video id."""
    if not VIDEO_ID.match(video_id or ""):
        raise YoutubeError("That is not a YouTube video id.")
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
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
    url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        with _ydl(opts) as ydl:
            info = ydl.extract_info(url, download=False)
            title = info.get("title") or video_id
            duration = info.get("duration") or 0
            if duration > MAX_DURATION:
                raise YoutubeError(f"That video is {duration // 60} min long; the limit is {MAX_DURATION // 60} min.")
            if out.exists():
                return out, title
            ydl.process_ie_result(info, download=True)
    except (YoutubeError, Cancelled):
        raise
    except Exception as e:
        raise YoutubeError(f"Download failed: {e}. If this keeps happening, update yt-dlp.", 502) from e
    if not out.exists():
        raise YoutubeError("Download finished but no audio file was produced (is ffmpeg working?).", 502)
    if on_progress:
        on_progress(1.0)
    return out, title
