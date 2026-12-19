// Sound for the keys: a recorded grand piano (Tone.js Sampler, Salamander samples) or one of the
// synthesizer voices from voices.js. Voices are built the first time they are chosen.
import * as Tone from "https://cdn.jsdelivr.net/npm/tone@15.0.4/+esm";
import { voiceById, DEFAULT_VOICE } from "./voices.js";

const SAMPLES = {};
for (const n of ["A0", "C1", "D#1", "F#1", "A1", "C2", "D#2", "F#2", "A2", "C3", "D#3", "F#3",
                 "A3", "C4", "D#4", "F#4", "A4", "C5", "D#5", "F#5", "A5", "C6", "D#6", "F#6",
                 "A6", "C7", "D#7", "F#7", "A7", "C8"]) {
  SAMPLES[n] = n.replace("#", "s") + ".mp3";
}

const POLYPHONY = 64;

export class KeyboardAudio {
  constructor(voiceId = DEFAULT_VOICE) {
    this.volume = new Tone.Volume(-4).toDestination();
    this.built = new Map(); // voice id -> instrument
    this.setVoice(voiceId);
  }

  _build(def) {
    let inst;
    if (def.sampler) {
      inst = new Tone.Sampler({ urls: SAMPLES, baseUrl: "https://tonejs.github.io/audio/salamander/", release: 1.2 });
      inst.connect(this.volume);
    } else {
      inst = new Tone.PolySynth(Tone[def.voice], def.options);
      inst.maxPolyphony = POLYPHONY;
      if (def.filter) inst.chain(new Tone.Filter(def.filter, "lowpass"), this.volume);
      else inst.connect(this.volume);
    }
    inst.volume.value = def.gain ?? 0;
    return inst;
  }

  /** Switch the sound of the keys. Unknown ids fall back to the default voice. */
  setVoice(id) {
    const def = voiceById(id);
    if (this.inst) this.stopAll();
    if (!this.built.has(def.id)) this.built.set(def.id, this._build(def));
    this.inst = this.built.get(def.id);
    this.voiceId = def.id;
    return def.id;
  }

  /** False while a sampled voice is still downloading; synth voices are always ready. */
  get loaded() { return this.inst.loaded ?? true; }
  get ready() { return Tone.loaded(); }

  /** Must be called from a user gesture before any sound plays. */
  async unlock() {
    if (Tone.getContext().state !== "running") await Tone.start();
  }

  now() { return Tone.now(); }

  /** Play a MIDI note `delay` seconds from now. */
  play(midi, duration, delay, velocity = 0.7) {
    if (!this.loaded) return;
    const note = Tone.Frequency(midi, "midi").toNote();
    this.inst.triggerAttackRelease(note, Math.max(duration, 0.05), Tone.now() + Math.max(delay, 0), velocity);
  }

  /** Immediate note for live input (computer keyboard, mouse) when no instrument is connected. */
  attack(midi, velocity = 0.7) {
    if (this.loaded) this.inst.triggerAttack(Tone.Frequency(midi, "midi").toNote(), Tone.now(), velocity);
  }
  release(midi) {
    if (this.loaded) this.inst.triggerRelease(Tone.Frequency(midi, "midi").toNote(), Tone.now());
  }

  /** A short C major chord, to hear what a voice sounds like. */
  preview() {
    [60, 64, 67].forEach((m, i) => this.play(m, 0.7, i * 0.06));
  }

  stopAll() { this.inst.releaseAll(); }

  setVolume(db) { this.volume.volume.value = db; }
}
