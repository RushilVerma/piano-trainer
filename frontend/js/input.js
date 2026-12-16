// Live input: a USB/Bluetooth MIDI keyboard via Web MIDI, plus a computer-keyboard fallback.

export class LiveInput {
  /** handlers: { onNoteOn(midi, velocity, source), onNoteOff(midi, source), onDevices(names[]) } */
  constructor(handlers) {
    this.h = handlers;
    this.pressed = new Map(); // midi -> source
    this.access = null;
    this.qwertyBase = 60; // C4
    this._bindQwerty();
  }

  get supported() { return !!navigator.requestMIDIAccess; }

  async connect() {
    if (!this.supported) throw new Error("This browser has no Web MIDI (use Chrome or Edge).");
    this.access = await navigator.requestMIDIAccess();
    const attach = () => {
      const names = [];
      for (const input of this.access.inputs.values()) {
        input.onmidimessage = (e) => this._onMidi(e.data);
        names.push(input.name);
      }
      this.h.onDevices?.(names);
    };
    this.access.onstatechange = attach;
    attach();
  }

  _onMidi([status, note, vel]) {
    const cmd = status & 0xf0;
    if (cmd === 0x90 && vel > 0) this._down(note, vel / 127, "midi");
    else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) this._up(note, "midi");
  }

  _down(m, v, src) {
    if (this.pressed.has(m)) return;
    this.pressed.set(m, src);
    this.h.onNoteOn?.(m, v, src);
  }
  _up(m, src) {
    if (!this.pressed.has(m)) return;
    this.pressed.delete(m);
    this.h.onNoteOff?.(m, src);
  }

  // A row = white keys, W row = black keys, like most DAWs. Z/X shift octave.
  _bindQwerty() {
    const map = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ";": 16 };
    const typing = (e) => /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== "range" && e.target.type !== "checkbox";
    window.addEventListener("keydown", (e) => {
      if (typing(e) || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "z") { this.qwertyBase = Math.max(24, this.qwertyBase - 12); return; }
      if (k === "x") { this.qwertyBase = Math.min(96, this.qwertyBase + 12); return; }
      if (k in map) this._down(this.qwertyBase + map[k], 0.7, "qwerty");
    });
    window.addEventListener("keyup", (e) => {
      const k = e.key.toLowerCase();
      if (k in map) {
        // release whatever octave it was pressed in
        for (const [m, src] of this.pressed) if (src === "qwerty" && (m - this.qwertyBase - map[k]) % 12 === 0) this._up(m, "qwerty");
      }
    });
    window.addEventListener("blur", () => { for (const [m, src] of [...this.pressed]) if (src === "qwerty") this._up(m, src); });
  }
}
