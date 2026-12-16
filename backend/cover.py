"""Pop song -> playable piano arrangement, for songs that are not piano recordings.

A piano transcriber fed a full mix turns voice, drums and synths into a mess of
notes. Instead: split the song into stems with Demucs, work out each part
separately, and snap the result to the song's beat and key.
  right hand = vocal melody (lead instrument while nobody is singing)
  left hand  = bass line plus a thinned version of the accompaniment pattern
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

SR = 22050
HOP = 256
RIGHT = (60, 83)  # C4..B5, above the app's default hand split
LEFT = (36, 59)   # C2..B3
MAJOR = (0, 2, 4, 5, 7, 9, 11)  # also covers the relative minor


def beat_grid(mix: np.ndarray, length: float) -> tuple[np.ndarray, float]:
    """Times of the rhythmic grid notes are snapped to, and the tempo in BPM."""
    import librosa

    tempo, beats = librosa.beat.beat_track(y=mix, sr=SR, hop_length=HOP, units="time")
    tempo = float(np.atleast_1d(tempo)[0])
    if len(beats) < 4:
        return np.arange(0, length + 0.25, 0.25), 120.0
    step = float(np.median(np.diff(beats)))
    while beats[0] - step > 0:
        beats = np.insert(beats, 0, beats[0] - step)
    while beats[-1] + step < length:
        beats = np.append(beats, beats[-1] + step)
    div = 2 if tempo > 110 else 4  # eighths for fast songs, sixteenths for slow
    grid = np.concatenate([np.linspace(a, b, div, endpoint=False) for a, b in zip(beats[:-1], beats[1:])])
    return np.append(grid, beats[-1]), tempo


def track_line(y: np.ndarray, grid: np.ndarray, lo: str, hi: str, frame: int,
               min_cells: int = 1) -> list[list]:
    """One-note-at-a-time transcription of a stem: [[start_cell, end_cell, midi, velocity]]."""
    import librosa

    if np.max(np.abs(y)) < 1e-3:
        return []
    f0, voiced, _ = librosa.pyin(y, fmin=librosa.note_to_hz(lo), fmax=librosa.note_to_hz(hi),
                                 sr=SR, frame_length=frame, hop_length=HOP)
    rms = librosa.feature.rms(y=y, frame_length=frame, hop_length=HOP)[0]
    n = min(len(f0), len(rms))
    f0, voiced, rms = f0[:n], voiced[:n], rms[:n]
    loud = np.percentile(rms, 95) + 1e-9
    voiced = voiced & (rms > 0.08 * loud)  # ignore bleed left over from separation
    if not voiced.any():
        return []
    midi = librosa.hz_to_midi(np.where(voiced, f0, np.nan))
    midi = midi - librosa.estimate_tuning(y=y, sr=SR)  # recordings are not always at A=440
    times = librosa.frames_to_time(np.arange(n), sr=SR, hop_length=HOP)
    onsets = librosa.onset.onset_detect(y=y, sr=SR, hop_length=HOP, units="time", backtrack=True)

    # which grid lines have a fresh attack (so a repeated pitch is struck again)
    struck = {int(np.argmin(np.abs(grid - t))) for t in onsets}

    notes: list[list] = []
    for i, (a, b) in enumerate(zip(grid[:-1], grid[1:])):
        sel = (times >= a) & (times < b)
        v = sel & voiced
        if not sel.any() or v.sum() < 0.45 * sel.sum():
            continue
        pitch = int(round(float(np.median(midi[v]))))
        vel = float(np.clip(np.mean(rms[v]) / loud, 0.35, 0.9))
        last = notes[-1] if notes else None
        if last and last[2] == pitch and i - last[1] <= 1 and i not in struck:
            last[1] = i + 1
        else:
            notes.append([i, i + 1, pitch, vel])
    return [x for x in notes if x[1] - x[0] >= min_cells]


def into_range(notes: list[list], lo: int, hi: int) -> None:
    """Move the whole line by octaves to sit in [lo, hi], then fold any stragglers."""
    if not notes:
        return
    shift = max(range(-48, 49, 12), key=lambda k: (sum(lo <= n[2] + k <= hi for n in notes), -abs(k)))
    for n in notes:
        p = n[2] + shift
        while p < lo:
            p += 12
        while p > hi:
            p -= 12
        n[2] = p


def snap_to_key(lines: list[list[list]]) -> None:
    """Sung slides and breathy notes often read a semitone off; pull them into the song's key."""
    weight = np.zeros(12)
    for line in lines:
        for s, e, pitch, _ in line:
            weight[pitch % 12] += e - s
    if not weight.sum():
        return
    in_key = [sum(weight[(k + i) % 12] for i in MAJOR) for k in range(12)]
    key = int(np.argmax(in_key))
    if in_key[key] < 0.8 * weight.sum():
        return  # chromatic or key-changing song: leave the notes alone
    scale = {(key + i) % 12 for i in MAJOR}
    for line in lines:
        for n in line:
            if n[2] % 12 not in scale:
                # of the two neighbours, take the one the song uses more
                n[2] = max((n[2] - 1, n[2] + 1), key=lambda p: weight[p % 12] * (p % 12 in scale))


def add_backing(melody: list[list], bass: list[list], backing: list[tuple], grid: np.ndarray) -> list[list]:
    """Left hand = bass plus the song's accompaniment pattern, thinned to stay playable.

    backing: (start_sec, end_sec, midi, velocity 0..1) from a polyphonic transcription.
    """
    cell = lambda t: int(np.argmin(np.abs(grid - t)))
    notes = []
    for start, end, pitch, vel in backing:
        s = min(cell(start), len(grid) - 2)
        notes.append([s, max(cell(end), s + 1), pitch, vel * 0.6])  # quieter than the tune
    into_range(notes, *LEFT)
    snap_to_key([melody, bass, notes])

    sung = {(n[0], n[2] % 12) for n in melody}
    bass_at = {n[0]: n for n in bass}
    riff_at: dict[int, list] = {}
    for n in notes:
        if (n[0], n[2] % 12) not in sung and n[0] not in riff_at or (
                n[0] in riff_at and n[3] > riff_at[n[0]][3]):
            riff_at[n[0]] = n

    left = []
    starts = sorted(set(bass_at) | set(riff_at))
    for i, s in enumerate(starts):
        chord = [bass_at[s]] if s in bass_at else []
        r = riff_at.get(s)
        # at most two notes, no wider than a hand can reach
        if r and (not chord or 0 < abs(r[2] - chord[0][2]) <= 12):
            chord.append(r)
        nxt = starts[i + 1] if i + 1 < len(starts) else len(grid) - 1
        left += [[s, max(s + 1, min(n[1], nxt)), n[2], n[3]] for n in chord]
    return left


def arrange(stems: dict[str, np.ndarray], midi_out: Path, backing: list[tuple]) -> None:
    """stems: mono float arrays at SR, keyed by Demucs source name."""
    import mido

    mix = sum(stems.values())
    grid, tempo = beat_grid(mix, len(mix) / SR)
    melody = track_line(stems["vocals"], grid, "C3", "C6", 2048)
    into_range(melody, *RIGHT)

    # Intro and interludes: borrow the lead line from the other instruments.
    others = sum(v for k, v in stems.items() if k not in ("vocals", "drums", "bass"))
    fill = track_line(others, grid, "C4", "C6", 2048)
    into_range(fill, *RIGHT)
    sung = np.zeros(len(grid), bool)
    for s, e, *_ in melody:
        sung[max(s - 8, 0): e + 8] = True
    melody = sorted(melody + [n for n in fill if not sung[n[0]:n[1]].any()])

    bass = track_line(stems["bass"], grid, "E1", "G3", 4096, min_cells=2)
    into_range(bass, *LEFT)
    left = add_backing(melody, bass, backing, grid)

    out = mido.MidiFile(ticks_per_beat=480)
    ticks = lambda sec: int(round(mido.second2tick(sec, 480, mido.bpm2tempo(120))))
    for line in (melody, left):
        track = mido.MidiTrack()
        out.tracks.append(track)
        events = []
        for s, e, pitch, vel in line:
            events.append((ticks(grid[s]), 1, pitch, int(vel * 127)))
            events.append((ticks(grid[e]) - 4, 0, pitch, 0))
        now = 0
        for tick, on, pitch, vel in sorted(events):
            track.append(mido.Message("note_on" if on else "note_off", note=pitch, velocity=vel,
                                      time=max(tick - now, 0)))
            now = max(tick, now)
    out.save(str(midi_out))
    print(f"[cover] tempo {tempo:.0f} BPM, melody {len(melody)} notes, left hand {len(left)} notes", flush=True)
