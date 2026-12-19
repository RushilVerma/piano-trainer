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

The app has three pages:

1. **Search** – type a song name and press Enter. The search sent to YouTube is *your words + the
   instrument* (default `piano`), e.g. “Blinding Lights piano”. You can also paste a YouTube link, open an
   audio or `.mid` file (or drag and drop one), or try the demo song. Pick a result to continue.
2. **Loading** – the audio is downloaded (with yt-dlp), then turned into piano notes. Videos over 15 minutes
   are refused. Cancel goes back to the search.
3. **Practice** – the falling-notes view.

The **⚙ Settings** button (top right of every page) holds:

- **Instrument** – the word added to every search (piano, piano cover, keyboard…).
- **Keyboard model** – search a keyboard (Yamaha P-125, Casio CT-S300, “61”…) to set your key range. The
  default is the **Yamaha PSR-F52** (61 keys, C2–C7). The key counts are from the makers' specs as I remember
  them; check yours or use a custom range.
- **Keys** – 25–88 keys or a custom range, or **Learn from keyboard** (press the lowest, then the highest key).
  Notes outside your range move by octaves and get a dashed outline.
- **Engine:** **Transkun** (default) transcribes the audio as it is, best for piano recordings. Turn on
  **Isolate piano** first for songs with vocals or drums. **Auto** listens for singing and picks for each
  song (piano pieces get Transkun on the isolated piano; songs with vocals get the piano cover).
  **Piano cover** is for songs with vocals: the sung tune in the right hand, the bass and a thinned backing
  pattern in the left. **ByteDance** (also detects the sustain pedal) is a second option for piano recordings.
- **Isolate piano:** turn on for songs with vocals or drums (Demucs).

On the practice page:

- **Voice ◀ ▶** – the sound of the keys, like the voice dial on a keyboard: Grand Piano (recorded), Electric
  Piano, Organ, Strings, Brass, Synth Lead, Synth Pad, Harpsichord, Bells and Synth Bass (synthesized in the
  browser). Changing it plays a short chord. It is used for the song's notes and for the keys you press.
  The voices are my own simple synth settings, not samples of any real keyboard.
- **Level:** Easy (one note per hand, slower), Medium (up to two per hand) or Hard (every note).
- **I play / Wait for me:** practice one or both hands; playback stops until you hit the keys.
- **Input:** USB MIDI keyboard (**Connect MIDI**), mouse, or computer keys
  (`A S D F…` white, `W E T Y U` black, `Z`/`X` octave). `Space` play/pause, arrows seek.

m4a/aac files you open yourself need ffmpeg on PATH. YouTube downloads do not: `imageio-ffmpeg` bundles one.
YouTube downloads work best with a JavaScript runtime installed (Node.js, Deno or Bun): without one YouTube
often answers `403 Forbidden`. The app finds `node` on PATH by itself, and a failed download is retried 3 times.
If search or download still fails, update yt-dlp: `.venv\Scripts\pip install -U "yt-dlp[default]"`.
Downloading from YouTube may go against its Terms of Service; use it for personal practice.

Models download on first use. Transcriptions and downloaded audio are cached in `backend/cache/`
(a 4-minute song is about 25 MB of audio; delete `backend/cache/yt/` to free the space).
The page loads Tone.js, @tonejs/midi and the piano samples from the internet.

## Tests

```powershell
.venv\Scripts\python -m pytest backend/tests -q
node --test frontend/tests
```

Both run without network, GPU or models.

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
