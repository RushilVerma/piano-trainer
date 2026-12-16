// Piano sound using Tone.js and the Salamander Grand Piano samples.
import * as Tone from "https://cdn.jsdelivr.net/npm/tone@15.0.4/+esm";

const SAMPLES = {};
for (const n of ["A0", "C1", "D#1", "F#1", "A1", "C2", "D#2", "F#2", "A2", "C3", "D#3", "F#3",
                 "A3", "C4", "D#4", "F#4", "A4", "C5", "D#5", "F#5", "A5", "C6", "D#6", "F#6",
                 "A6", "C7", "D#7", "F#7", "A7", "C8"]) {
  SAMPLES[n] = n.replace("#", "s") + ".mp3";
}

export class PianoAudio {
  constructor() {
    this.volume = new Tone.Volume(-4).toDestination();
    this.sampler = new Tone.Sampler({
      urls: SAMPLES,
      baseUrl: "https://tonejs.github.io/audio/salamander/",
      release: 1.2,
    }).connect(this.volume);
    this.ready = Tone.loaded();
  }

  /** Must be called from a user gesture before any sound plays. */
  async unlock() {
    if (Tone.getContext().state !== "running") await Tone.start();
  }

  now() { return Tone.now(); }

  /** Play a MIDI note `delay` seconds from now. */
  play(midi, duration, delay, velocity = 0.7) {
    if (!this.sampler.loaded) return;
    const note = Tone.Frequency(midi, "midi").toNote();
    this.sampler.triggerAttackRelease(note, Math.max(duration, 0.05), Tone.now() + Math.max(delay, 0), velocity);
  }

  /** Immediate note for live input (QWERTY keyboard) when no instrument is connected. */
  attack(midi, velocity = 0.7) {
    if (this.sampler.loaded) this.sampler.triggerAttack(Tone.Frequency(midi, "midi").toNote(), Tone.now(), velocity);
  }
  release(midi) {
    if (this.sampler.loaded) this.sampler.triggerRelease(Tone.Frequency(midi, "midi").toNote(), Tone.now());
  }

  stopAll() { this.sampler.releaseAll(); }

  setVolume(db) { this.volume.volume.value = db; }
}
