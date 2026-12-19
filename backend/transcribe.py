"""Audio -> piano MIDI, using existing pretrained models (no training).

Pipeline:
  1. (optional) Demucs htdemucs_6s isolates the piano stem from a full mix.
  2. A piano transcription model turns the audio into MIDI:
       - "bytedance": qiuqiangkong/piano_transcription_inference (notes + sustain pedal)
       - "transkun":  Yujia-Yan/Transkun (newer, often more accurate on solo piano)

Usable as a library (see transcribe_file) or from the command line:
  python transcribe.py song.mp3 out.mid --separate --engine bytedance
"""
from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODELS_DIR = ROOT / "models"
CACHE_DIR = ROOT / "cache"

BYTEDANCE_CKPT = MODELS_DIR / "note_F1=0.9677_pedal_F1=0.9186.pth"
BYTEDANCE_URL = (
    "https://zenodo.org/record/4034264/files/"
    "CRNN_note_F1%3D0.9677_pedal_F1%3D0.9186.pth?download=1"
)

ENGINES = ("auto", "bytedance", "transkun", "cover_full")
DEFAULT_ENGINE = "transkun"
VOCAL_TIME = 0.15  # "auto": sung for more than this share of the song means it needs a cover

_gpu_lock = threading.Lock()  # one model run at a time; the GPU has limited memory
_models: dict[str, object] = {}  # loaded models are kept between requests


def log(msg: str) -> None:
    print(f"[transcribe] {msg}", flush=True)


def device() -> str:
    import torch

    return "cuda" if torch.cuda.is_available() else "cpu"


def engine_status() -> dict[str, bool]:
    """Which engines are installed."""
    import importlib.util

    return {
        "bytedance": importlib.util.find_spec("piano_transcription_inference") is not None,
        "transkun": importlib.util.find_spec("transkun") is not None,
        "demucs": importlib.util.find_spec("demucs") is not None,
        "auto": all(importlib.util.find_spec(m) is not None for m in ("demucs", "transkun")),
        "cover_full": all(importlib.util.find_spec(m) is not None for m in ("demucs", "transkun")),
    }


# ---------------------------------------------------------------- audio I/O

def load_audio(path: Path, sr: int, mono: bool):
    """Returns float32 numpy array: (samples,) if mono else (channels, samples)."""
    import librosa
    import numpy as np

    audio, _ = librosa.load(str(path), sr=sr, mono=mono)
    if not mono and audio.ndim == 1:
        audio = np.stack([audio, audio])
    return audio.astype("float32")


def write_wav(path: Path, audio, sr: int) -> None:
    import soundfile as sf

    data = audio.T if audio.ndim == 2 else audio  # soundfile wants (samples, channels)
    sf.write(str(path), data, sr)


# ---------------------------------------------------------------- 1. separation

def separate_stems(src: Path) -> tuple[dict, int]:
    """Split a song with Demucs htdemucs_6s -> ({source: (channels, samples)}, samplerate)."""
    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    if "demucs" not in _models:
        log("loading Demucs htdemucs_6s (first run downloads ~50 MB)")
        m = get_model("htdemucs_6s")
        m.eval()
        _models["demucs"] = m
    model = _models["demucs"]

    wav = torch.from_numpy(load_audio(src, model.samplerate, mono=False))
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    wav = (wav - mean) / std
    log(f"separating instruments on {device()}")
    with torch.no_grad():
        sources = apply_model(
            model, wav[None], device=device(), split=True, overlap=0.25, progress=False
        )[0]
    sources = sources * std + mean
    return {name: sources[i].cpu().numpy() for i, name in enumerate(model.sources)}, model.samplerate


def has_vocals(stems: dict) -> bool:
    """Is someone singing for a real part of the song?"""
    import numpy as np

    hop = 4410  # about 0.1 s
    n = next(iter(stems.values())).shape[1]
    power = {k: np.array([np.mean(v[:, i:i + hop] ** 2) for i in range(0, n - hop, hop)])
             for k, v in stems.items()}
    total = sum(power.values())
    heard = total > 0.02 * np.percentile(total, 95)  # skip silence
    if not heard.any():
        return False
    share = float(np.mean(power["vocals"][heard] > 0.15 * total[heard]))
    log(f"vocals in {share:.0%} of the song")
    return share > VOCAL_TIME


def transcribe_cover(src: Path, midi_out: Path, separated: tuple | None = None) -> None:
    """Piano arrangement of a song with vocals (see cover.py)."""
    import librosa
    import mido

    try:
        from . import cover
    except ImportError:  # run as a script
        import cover

    stems, sr = separated or separate_stems(src)
    mono = {k: librosa.resample(v.mean(0), orig_sr=sr, target_sr=cover.SR) for k, v in stems.items()}
    # transcribe the instruments alone (no voice or drums) for the left hand
    with tempfile.TemporaryDirectory() as td:
        wav, mid = Path(td) / "backing.wav", Path(td) / "backing.mid"
        write_wav(wav, sum(v for k, v in stems.items() if k not in ("vocals", "drums")), sr)
        transcribe_transkun(wav, mid)
        backing, held, now = [], {}, 0.0
        for msg in mido.MidiFile(str(mid)):
            now += msg.time
            if msg.type not in ("note_on", "note_off"):
                continue
            if msg.type == "note_on" and msg.velocity > 0:
                held[msg.note] = (now, msg.velocity / 127)
            elif msg.note in held:
                start, vel = held.pop(msg.note)
                backing.append((start, now, msg.note, vel))
    log("building the piano arrangement")
    cover.arrange(mono, midi_out, backing)


# ---------------------------------------------------------------- 2. transcription

def _ensure_bytedance_checkpoint() -> Path:
    # The package's own downloader shells out to wget, which Windows lacks.
    if BYTEDANCE_CKPT.exists() and BYTEDANCE_CKPT.stat().st_size > 1.6e8:
        return BYTEDANCE_CKPT
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    tmp = BYTEDANCE_CKPT.with_suffix(".part")
    log("downloading ByteDance piano checkpoint (~165 MB, one time)")
    with urllib.request.urlopen(BYTEDANCE_URL) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f, length=1 << 20)
    tmp.replace(BYTEDANCE_CKPT)
    return BYTEDANCE_CKPT


def transcribe_bytedance(audio_path: Path, midi_out: Path) -> None:
    from piano_transcription_inference import PianoTranscription, sample_rate

    if "bytedance" not in _models:
        ckpt = _ensure_bytedance_checkpoint()
        _models["bytedance"] = PianoTranscription(device=device(), checkpoint_path=str(ckpt))
    audio = load_audio(audio_path, sample_rate, mono=True)
    log(f"transcribing with ByteDance on {device()}")
    _models["bytedance"].transcribe(audio, str(midi_out))


def transcribe_transkun(audio_path: Path, midi_out: Path) -> None:
    # Transkun is used through its CLI; give it a plain WAV so no ffmpeg is needed.
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "in.wav"
        write_wav(wav, load_audio(audio_path, 44100, mono=False), 44100)
        log(f"transcribing with Transkun on {device()}")
        subprocess.run(
            [sys.executable, "-m", "transkun.transcribe", str(wav), str(midi_out),
             "--device", device()],
            check=True,
        )


# ---------------------------------------------------------------- public API

def transcribe_file(src: Path, separate: bool = False, engine: str = DEFAULT_ENGINE) -> tuple[Path, str]:
    """Transcribe an audio file. Returns (cached MIDI path, engine actually used).

    "auto" picks "cover_full" for songs with singing, else Transkun on the isolated piano.
    """
    if engine not in ENGINES:
        raise ValueError(f"unknown engine {engine!r}; choose from {ENGINES}")
    digest = hashlib.sha1(src.read_bytes()).hexdigest()[:16]
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    with _gpu_lock, tempfile.TemporaryDirectory() as td:
        stems = None
        if engine == "auto":
            choice = CACHE_DIR / f"{digest}_auto.txt"
            if choice.exists():
                engine = choice.read_text().strip()
            else:
                stems = separate_stems(src)
                engine = "cover_full" if has_vocals(stems[0]) else "transkun"
                choice.write_text(engine)
            separate = engine == "transkun"
            log(f"auto -> {engine}")
        if engine == "cover_full":
            separate = False  # it does its own separation

        out = CACHE_DIR / f"{digest}_{engine}_{'sep' if separate else 'raw'}.mid"
        if out.exists():
            log(f"cache hit {out.name}")
            return out, engine

        tmp_mid = Path(td) / "out.mid"
        if engine == "cover_full":
            transcribe_cover(src, tmp_mid, stems)
        else:
            audio = src
            if separate:
                stems = stems or separate_stems(src)
                audio = Path(td) / "piano.wav"
                write_wav(audio, stems[0]["piano"], stems[1])
            run = transcribe_bytedance if engine == "bytedance" else transcribe_transkun
            run(audio, tmp_mid)
        shutil.copyfile(tmp_mid, out)
    log(f"done -> {out.name}")
    return out, engine


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("audio", type=Path)
    p.add_argument("midi_out", type=Path)
    p.add_argument("--separate", action="store_true", help="isolate piano with Demucs first")
    p.add_argument("--engine", choices=ENGINES, default=DEFAULT_ENGINE)
    a = p.parse_args()
    shutil.copyfile(transcribe_file(a.audio, a.separate, a.engine)[0], a.midi_out)
    print(a.midi_out)


if __name__ == "__main__":
    main()
