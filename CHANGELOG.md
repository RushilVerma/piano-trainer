# Changelog

What changed in each release, newest first. The number at the top must match the `VERSION` file
(a test checks this). To release: add an entry here, change `VERSION`, run
`python -m desktop.build_zip`, and commit them together.

## Unreleased

### Added
- A JavaScript port of Transkun's front end, decoding and segment stitching (`frontend/js/transkun/`), plus
  `tools/export_transkun_onnx.py` for the network. Not used by the page yet: the website still writes notes with
  Basic Pitch. Checked against PyTorch Transkun on a 30 s clip: all 137 notes matched, velocities identical.

## [1.0.0] - 2026-12-19

First release: a website and a Windows desktop app.

### Added
- Search page: type a song, and YouTube is searched for your words plus the instrument (default `piano`).
  yt-dlp downloads the audio (3 tries, uses a JavaScript runtime, 15-minute limit).
- Loading page with the download and note-writing steps, cancel, and clear failure messages.
- Settings: instrument word, searchable keyboard model (default Yamaha PSR-F52, 61 keys), engine, isolate piano.
- Voice switch on the practice page: Grand Piano plus 9 synthesized voices.
- Website mode: the page asks `/health`; with no backend it shows an upload box and writes the notes in the
  browser (Spotify Basic Pitch, clips up to 10 minutes), with a Download MIDI button.
- Desktop app for Windows: installer zip with `setup.ps1` (Python, PyTorch for CUDA or CPU, models),
  `start.ps1` and `Start Piano Trainer.bat`; built with `python -m desktop.build_zip`.
- Upload jobs on the backend (`POST /api/jobs/file`, 200 MB limit).
- Version number: the `VERSION` file, shown in `/health`, the page, the launcher title and the zip name.

### Changed
- Transkun is the default engine.
- The JS tests moved to `tests/`, so `frontend/` holds only the files to deploy.

### Removed
- The Cloudflare Workers + Containers setup (it needs a paid plan): the website is static files.
