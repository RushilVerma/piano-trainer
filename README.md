# Piano Trainer

Turn a song into piano notes and practice it with a falling-notes view.
Uses pretrained open-source models; nothing is trained from scratch.

## Demo

The built-in demo song, playing (blue is the left hand, green the right):

![Demo song playing: falling notes over an 88-key piano](docs/screenshots/demo-playing.png)

Practising both hands on 61 keys with **Wait for me**, paused until the keys are pressed:

![Wait mode on a 61-key piano with the score counters](docs/screenshots/demo-wait-mode.png)

## Run

From this folder, in PowerShell:

```powershell
.venv\Scripts\python -m uvicorn backend.app:app --port 8000
```

Open http://localhost:8000 in Chrome or Edge.

### First-time setup on another machine

```powershell
python -m venv .venv
```
```powershell
.venv\Scripts\pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu126
```
```powershell
.venv\Scripts\pip install -r backend\requirements.txt
```

(The `.venv` on this machine was created with `--system-site-packages` to reuse the installed CUDA torch.)

## Use

- **Open song…** (or drag and drop): mp3, wav, flac, ogg, or a `.mid` file. m4a/aac need ffmpeg on PATH.
- **Engine:** **Auto** (default) listens for singing and picks one of the two below (piano pieces get
  Transkun on the isolated piano). **Piano cover** is for songs with vocals: the sung tune in the right hand, the
  bass and a thinned backing pattern in the left. **Transkun** or **ByteDance** (also detects the
  sustain pedal) for recordings of a real piano.
- **Isolate piano:** turn on for songs with vocals or drums (Demucs).
- **Level:** Easy (one note per hand, slower), Medium (up to two per hand) or Hard (every note).
- **My piano:** choose 25–88 keys, type a custom range, or **Learn from keyboard**.
  Notes outside your range move by octaves and get a dashed outline.
- **I play / Wait for me:** practice one or both hands; playback stops until you hit the keys.
- **Input:** USB MIDI keyboard (**Connect MIDI**), mouse, or computer keys
  (`A S D F…` white, `W E T Y U` black, `Z`/`X` octave). `Space` play/pause, arrows seek.

Models download on first use. Transcriptions are cached in `backend/cache/`.
The page loads Tone.js, @tonejs/midi and the piano samples from the internet.

## Command line

```powershell
.venv\Scripts\python backend\transcribe.py song.mp3 song.mid --separate
```

## Fine-tuning (later)

Both engines were trained on solo piano (MAESTRO). To adapt one to your recordings you need
paired audio + aligned MIDI; see the training scripts in
[Transkun](https://github.com/Yujia-Yan/Transkun) and
[piano_transcription](https://github.com/bytedance/piano_transcription).

## Limits

- Hand assignment is a simple pitch split (or MIDI track), so crossed hands are wrong.
- Full-band songs give noisier results than solo piano.
- No note editor yet: fix mistakes in a MIDI editor via **Download MIDI**.
