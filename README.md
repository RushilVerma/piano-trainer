# Piano Trainer

Turn a song into piano notes and practice it with a falling-notes view.
Uses pretrained open-source models; nothing is trained from scratch.

Current version: see [VERSION](VERSION). What changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## Demo

**Desktop app** (search, upload, practice). The recording is sped up 2x while the notes are written; the
[full video](docs/video/desktop-demo.mp4) has no sound, since a screen recording of the headless browser
carries none.

![Desktop app: search page, settings, upload, writing the notes, practice](docs/video/desktop-demo.gif)

**Website** (upload only, the notes are written in the browser): [full video](docs/video/web-demo.mp4).

![Website: upload page, settings, notes written in the browser, practice](docs/video/web-demo.gif)

| Desktop app: search | Settings: keyboard model | Writing the notes |
|---|---|---|
| ![](docs/screenshots/desktop-search.png) | ![](docs/screenshots/desktop-settings.png) | ![](docs/screenshots/desktop-loading.png) |

| Website: upload page | Website: settings | Practice: voice switch |
|---|---|---|
| ![](docs/screenshots/web-home.png) | ![](docs/screenshots/web-settings.png) | ![](docs/screenshots/desktop-voice.png) |

The built-in demo song, playing (blue is the left hand, green the right):

![Demo song playing: falling notes over an 88-key piano](docs/screenshots/demo-playing.png)

Practising both hands on 61 keys with **Wait for me**, paused until the keys are pressed:

![Wait mode on a 61-key piano with the score counters](docs/screenshots/demo-wait-mode.png)

## Two ways to use it

| | **Website** | **Desktop app** (Windows) |
|---|---|---|
| Search YouTube by song name | no | yes |
| Upload an audio file | yes, transcribed **in your browser** (Spotify Basic Pitch) | yes, transcribed on your PC (Transkun / ByteDance / Demucs engines, uses the GPU if there is one) |
| Accuracy | rougher: on two test clips it matched Transkun's notes with F1 0.53 and 0.79 (onset within 50 ms) | best |
| Needs | any modern browser; the audio never leaves your device; clips up to 10 minutes | the one-time install below (3-5 GB) |

The website has a **Desktop app** button that downloads the installer zip. The app shows the search page
only when the local backend is running (the page asks `/health`); anywhere else it shows the upload page.

### Desktop app

Download `PianoTrainer-windows-v<version>.zip`, unzip it anywhere, and double-click **Start Piano Trainer.bat**.
The first start installs Python, PyTorch (CUDA if an NVIDIA GPU is found, otherwise CPU) and the models into
the same folder, which takes a while; later starts open at once. See `desktop/README.txt` (shipped in the zip).
The installer is unsigned, so Windows SmartScreen may warn: choose *More info* > *Run anyway*.
Only Windows 10/11 is supported; I have not tried other systems.

### Run from source

From this folder, in PowerShell:

```powershell
.venv\Scripts\python -m uvicorn backend.app:app --port 8000
```

Open http://localhost:8000 in Chrome or Edge (the backend serves the page, so it opens in desktop mode).

First-time setup on another machine:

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

### Publishing the website

The website is the `frontend/` folder: plain static files, no build step. Cloudflare's free plan is enough, and
any static host works. Two ways to publish it:

- **Upload by hand:** upload the `frontend/` folder.
- **Git-connected Cloudflare deploy:** `wrangler.jsonc` points the Worker `piano-trainer` at `frontend/`. Leave the
  build command empty and use the default deploy command, `npx wrangler deploy`. The zip is committed, so
  nothing has to be built.

**Releasing a new version**

1. Add an entry to `CHANGELOG.md`, and change the number in the `VERSION` file (`1.2.3` form). A test fails
   if the newest changelog entry and `VERSION` disagree.
2. Run `.venv\Scripts\python -m desktop.build_zip`. It writes
   `frontend/downloads/PianoTrainer-windows-v<version>.zip` (about 50 KB), deletes the older zip, and rewrites
   `frontend/config.js` so the download button points at the new file.
3. Commit `CHANGELOG.md`, `VERSION`, `frontend/config.js` and the zip together, then publish (push, or upload `frontend/`).
   `frontend/_headers` sets a few security headers on Cloudflare.

Rebuild whenever `backend/`, `frontend/` or `desktop/` change, because the zip holds a copy of the app. The
version shows in the page (Settings, and on the download button), in `/health`, in the launcher window title
and in `README.txt` inside the zip. To host the zip elsewhere (a GitHub release, for instance), put its full
address in `downloadUrl` in `frontend/config.js` after building.

The page loads Tone.js, @tonejs/midi, TensorFlow.js and Basic Pitch (with its model) from jsDelivr, and the
piano samples from the internet.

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

## Tests

```powershell
.venv\Scripts\pip install -r backend\requirements-dev.txt
.venv\Scripts\python -m pytest backend/tests -q
node --test tests
```

None of them needs network, GPU or models. Node 20+ is needed for the frontend tests.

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
