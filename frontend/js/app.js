// Main app: loading songs, the playback clock, wait mode, scoring and UI wiring.
import { PRESETS, normalizeRange, parseNoteName, noteName } from "./keyboard.js";
import { parseMidi, fitSong, bestOctaveShift, demoSong } from "./song.js";
import { Renderer, lowerBound } from "./renderer.js";
import { PianoAudio } from "./audio.js";
import { LiveInput } from "./input.js";

const $ = (id) => document.getElementById(id);
const STORE = "pianoTrainer.v1";
const HIT_WINDOW = 0.3; // seconds either side of a note that still counts as on time

const SELF_SEPARATING = ["auto", "cover_full"];
const settings = Object.assign(
  { preset: "88", low: 36, high: 96, transpose: 0, handMode: "split", split: 60, speed: 1,
    zoom: 3, practice: "", wait: false, mute: true, engine: "auto", separate: false, level: "hard" },
  JSON.parse(localStorage.getItem(STORE) || "{}"),
);
// Saved settings from before "auto" existed: switch them once.
if (!settings.autoDefault) Object.assign(settings, { engine: "auto", level: "hard", autoDefault: true });
const save = () => localStorage.setItem(STORE, JSON.stringify(settings));

const renderer = new Renderer($("view"));
const audio = new PianoAudio();

let song = null;                 // parsed MIDI (unfitted)
let fitted = { notes: [], duration: 0, maxLen: 0 };
let practice = new Set();        // hands the user plays: "L", "R"
let practiceNotes = [];          // fitted notes of those hands
let gates = [];                  // wait-mode stops: { time, pitches:Set, hit:Set }
const judged = new Set();        // ids of practice notes already scored
const score = { hit: 0, miss: 0, wrong: 0 };
const clock = { playing: false, time: 0, schedIdx: 0, gateIdx: 0, judgeIdx: 0, waiting: false };
let learn = null;                // range learning: { step, low }
let midiConnected = false;

// ------------------------------------------------------------------ keyboard range

function currentRange() {
  const p = settings.preset === "custom" ? settings : PRESETS.get(settings.preset) || PRESETS.get("88");
  return normalizeRange(p.low, p.high);
}

function refit() {
  const { low, high } = currentRange();
  renderer.setRange(low, high);
  practice = new Set(settings.practice.split("").filter(Boolean));
  if (!song) return;
  fitted = fitSong(song, { low, high, transpose: settings.transpose, handMode: settings.handMode, split: settings.split, level: settings.level });
  practiceNotes = fitted.notes.filter((n) => practice.has(n.hand));
  gates = [];
  for (const n of practiceNotes) {
    const last = gates[gates.length - 1];
    if (last && n.time - last.time < 0.04) last.pitches.add(n.midi);
    else gates.push({ time: n.time, pitches: new Set([n.midi]), hit: new Set() });
  }
  $("seek").max = fitted.duration.toFixed(2);
  const count = fitted.notes.length < fitted.total ? `${fitted.notes.length} of ${fitted.total}` : fitted.total;
  const parts = [`${count} notes on ${noteName(low)}–${noteName(high)}`];
  if (fitted.shifted) parts.push(`${fitted.shifted} moved by octaves to fit (dashed outline)`);
  if (fitted.dropped) parts.push(`${fitted.dropped} dropped (range smaller than an octave)`);
  $("fitInfo").textContent = parts.join(" · ");
  seekTo(clock.time);
}

// ------------------------------------------------------------------ clock & playback

function seekTo(t) {
  clock.time = Math.max(0, Math.min(t, fitted.duration || 0));
  clock.schedIdx = lowerBound(fitted.notes, clock.time);
  clock.gateIdx = gates.findIndex((g) => g.time >= clock.time - 1e-3);
  if (clock.gateIdx < 0) clock.gateIdx = gates.length;
  for (let i = clock.gateIdx; i < gates.length; i++) gates[i].hit.clear();
  clock.judgeIdx = lowerBound(practiceNotes, clock.time - HIT_WINDOW);
  judged.clear();
  audio.stopAll();
}

function pendingGate() {
  if (!settings.wait || !practice.size) return null;
  return gates[clock.gateIdx] || null;
}

function advance(dt) {
  let next = clock.time + dt * settings.speed;
  const g = pendingGate();
  clock.waiting = false;
  if (g && next >= g.time) { next = Math.max(clock.time, g.time); clock.waiting = true; }
  clock.time = next;
  schedule();
  judgeMisses();
  if (clock.time >= fitted.duration + 0.3) setPlaying(false);
}

function schedule() {
  const notes = fitted.notes;
  const horizon = clock.time + 0.12 * settings.speed;
  const g = pendingGate();
  while (clock.schedIdx < notes.length) {
    const n = notes[clock.schedIdx];
    if (n.time > horizon) break;
    if (g && n.time >= g.time - 1e-3) break; // hold everything until the user plays the gate
    clock.schedIdx++;
    if (n.time < clock.time - 0.05) continue;
    if (settings.mute && practice.has(n.hand)) continue;
    audio.play(n.midi, (n.soundEnd - n.time) / settings.speed, (n.time - clock.time) / settings.speed, n.velocity);
  }
}

function judgeMisses() {
  while (clock.judgeIdx < practiceNotes.length && practiceNotes[clock.judgeIdx].time < clock.time - HIT_WINDOW) {
    const n = practiceNotes[clock.judgeIdx++];
    if (!judged.has(n.id)) { judged.add(n.id); score.miss++; }
  }
}

async function setPlaying(on) {
  if (on) {
    await audio.unlock();
    if (!audio.sampler.loaded) {
      const before = $("status").textContent;
      setStatus("Loading piano sounds…");
      await audio.ready;
      setStatus(before);
    }
    if (clock.time >= fitted.duration) seekTo(0);
  } else {
    audio.stopAll();
  }
  clock.playing = on;
  $("play").textContent = on ? "❚❚ Pause" : "▶ Play";
}

// ------------------------------------------------------------------ live input

function onNoteOn(m, velocity, src) {
  if (src !== "midi") audio.attack(m, velocity); // a real piano makes its own sound
  if (learn) return learnStep(m);
  if (!song || !practice.size) return;

  // score: nearest unscored practice note of this pitch inside the window
  let found = null;
  for (let i = clock.judgeIdx; i < practiceNotes.length; i++) {
    const n = practiceNotes[i];
    if (n.time > clock.time + HIT_WINDOW) break;
    if (n.midi === m && !judged.has(n.id) && Math.abs(n.time - clock.time) <= HIT_WINDOW) { found = n; break; }
  }
  if (found) { judged.add(found.id); score.hit++; } else score.wrong++;

  const g = pendingGate();
  if (g && g.pitches.has(m) && g.time - clock.time <= HIT_WINDOW + 0.05) {
    g.hit.add(m);
    if (g.hit.size === g.pitches.size) clock.gateIdx++;
  }
}

function onNoteOff(m, src) {
  if (src !== "midi") audio.release(m);
}

const input = new LiveInput({
  onNoteOn, onNoteOff,
  onDevices(names) {
    midiConnected = names.length > 0;
    $("midi").textContent = midiConnected ? `🎹 ${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ""}` : "No MIDI device found";
    $("midi").classList.toggle("on", midiConnected);
  },
});

async function connectMidi() {
  try { await input.connect(); }
  catch (e) { setStatus(e.message, true); }
}

async function startLearn() {
  if (!midiConnected) await connectMidi();
  learn = { step: 0 };
  setStatus("Press the LOWEST key on your keyboard… (or type it into the custom range boxes)");
}

function learnStep(m) {
  if (learn.step === 0) {
    learn = { step: 1, low: m };
    setStatus(`Lowest key: ${noteName(m)}. Now press the HIGHEST key…`);
  } else {
    const r = normalizeRange(learn.low, m);
    learn = null;
    Object.assign(settings, { preset: "custom", low: r.low, high: r.high });
    syncControls(); save(); refit();
    setStatus(`Keyboard set to ${noteName(r.low)}–${noteName(r.high)} (${r.high - r.low + 1} keys).`);
  }
}

// ------------------------------------------------------------------ loading songs

function setStatus(msg, err = false) {
  $("status").textContent = msg;
  $("status").classList.toggle("err", err);
}

function loadSong(parsed, label) {
  setPlaying(false);
  song = parsed;
  clock.time = 0;
  Object.assign(score, { hit: 0, miss: 0, wrong: 0 });
  refit();
  const first = fitted.notes[0]?.time ?? 0;
  setStatus(`${label} · ${fmt(fitted.duration)} · ${song.trackCount} track(s)`
    + (first > 5 ? ` · silent until the first note at ${fmt(first)}` : ""));
}

async function openFile(file) {
  const isMidi = /\.midi?$/i.test(file.name);
  $("download").hidden = true;
  if (isMidi) {
    try { loadSong(parseMidi(await file.arrayBuffer()), file.name); }
    catch (e) { setStatus(`Could not read MIDI: ${e.message}`, true); }
    return;
  }

  const form = new FormData();
  form.append("file", file);
  form.append("engine", settings.engine);
  form.append("separate", settings.separate && !SELF_SEPARATING.includes(settings.engine) ? "true" : "false");
  const started = performance.now();
  const tick = setInterval(() => {
    const s = Math.round((performance.now() - started) / 1000);
    $("busyText").textContent = `${SELF_SEPARATING.includes(settings.engine) ? "Listening to and converting" : settings.separate ? "Isolating piano + transcribing" : "Transcribing"} “${file.name}”… ${s}s`
      + (s > 20 ? "\n(first run also downloads the models)" : "");
  }, 250);
  $("busy").hidden = false;
  try {
    const res = await fetch("/api/transcribe", { method: "POST", body: form });
    if (!res.ok) {
      let detail = res.statusText;
      try { detail = (await res.json()).detail || detail; } catch {}
      throw new Error(detail);
    }
    const blob = await res.blob();
    const used = res.headers.get("X-Engine");
    const how = used === "cover_full" ? "piano cover, singing detected"
      : settings.engine === "auto" ? "isolated piano with Transkun, no singing detected" : used;
    loadSong(parseMidi(await blob.arrayBuffer()), `${file.name} (${how})`);
    if (used !== "cover_full" && (form.get("separate") === "true" || settings.engine === "auto") && fitted.total < fitted.duration) { // under 1 note/s
      // In Auto the checkbox is disabled, so the way out is to pick an engine by hand.
      const fix = form.get("engine") === "auto"
        ? "Set Engine to Transkun, leave “Isolate piano” unticked"
        : "Untick it";
      setStatus(`“Isolate piano” found only ${fitted.total} notes, so there will be long silences. `
        + `${fix} and open the file again.`, true);
    }
    const a = $("download");
    if (a.href) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(blob);
    a.download = file.name.replace(/\.[^.]+$/, "") + ".mid";
    a.hidden = false;
  } catch (e) {
    const offline = e instanceof TypeError;
    setStatus(offline
      ? "Can't reach the transcription server. Start it with: .venv\\Scripts\\python -m uvicorn backend.app:app --port 8000"
      : `Transcription failed: ${e.message}`, true);
  } finally {
    clearInterval(tick);
    $("busy").hidden = true;
  }
}

// ------------------------------------------------------------------ render loop

const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
let lastTs = performance.now();
let lastUi = 0;

function frame(ts) {
  const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
  lastTs = ts;
  if (clock.playing && song) advance(dt);

  const t = clock.time;
  const notes = fitted.notes;
  const active = new Map();
  const soon = new Set();
  for (let i = lowerBound(notes, t - fitted.maxLen - 0.1); i < notes.length; i++) {
    const n = notes[i];
    if (n.time > t + HIT_WINDOW) break;
    if (n.time <= t + 0.001 && n.end > t) active.set(n.midi, n);
    else if (n.time > t) soon.add(n.midi);
  }

  renderer.draw({
    notes, time: t, lookahead: settings.zoom, maxLen: fitted.maxLen, active, soon,
    pressed: input.pressed, practice, practiceActive: practice.size > 0, hasSong: !!song,
    paused: !clock.playing || clock.waiting, dt,
  });

  if (ts - lastUi > 100) {
    lastUi = ts;
    $("time").textContent = `${fmt(t)} / ${fmt(fitted.duration)}`;
    if (document.activeElement !== $("seek")) $("seek").value = t;
    const total = score.hit + score.miss;
    $("score").textContent = practice.size
      ? `${clock.waiting ? "⏸ waiting · " : ""}✓ ${score.hit}  ✗ ${score.miss}  wrong ${score.wrong}` +
        (total ? `  ${Math.round((100 * score.hit) / total)}%` : "")
      : "";
  }
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ controls

function syncControls() {
  $("level").value = settings.level;
  $("preset").value = settings.preset;
  $("customRange").hidden = settings.preset !== "custom";
  $("low").value = noteName(settings.low);
  $("high").value = noteName(settings.high);
  $("trOut").value = settings.transpose > 0 ? `+${settings.transpose}` : settings.transpose;
  $("handMode").value = settings.handMode;
  $("split").value = noteName(settings.split);
  $("split").disabled = settings.handMode !== "split";
  $("speed").value = String(settings.speed);
  $("zoom").value = settings.zoom;
  $("practice").value = settings.practice;
  $("wait").checked = settings.wait;
  $("mute").checked = settings.mute;
  $("engine").value = settings.engine;
  $("separate").checked = settings.separate && !SELF_SEPARATING.includes(settings.engine);
  $("separate").disabled = SELF_SEPARATING.includes(settings.engine);
}

for (const [key, p] of PRESETS) $("preset").add(new Option(p.label, key));

const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
const change = (id, fn) => on(id, "change", () => { fn($(id)); syncControls(); save(); });

change("level", (el) => { settings.level = el.value; Object.assign(score, { hit: 0, miss: 0, wrong: 0 }); refit(); });
change("preset", (el) => { settings.preset = el.value; refit(); });
for (const id of ["low", "high"]) {
  change(id, (el) => {
    const m = parseNoteName(el.value);
    el.classList.toggle("bad", m === null);
    if (m === null) return;
    settings[id] = m;
    const r = normalizeRange(settings.low, settings.high);
    Object.assign(settings, r);
    refit();
  });
}
document.querySelectorAll("[data-tr]").forEach((b) => b.addEventListener("click", () => {
  settings.transpose = Math.max(-24, Math.min(24, settings.transpose + Number(b.dataset.tr)));
  syncControls(); save(); refit();
}));
on("autoOct", "click", () => {
  if (!song) return;
  const { low, high } = currentRange();
  settings.transpose += bestOctaveShift(song, low, high, settings.transpose);
  syncControls(); save(); refit();
});
change("handMode", (el) => { settings.handMode = el.value; refit(); });
change("split", (el) => { const m = parseNoteName(el.value); if (m !== null) { settings.split = m; refit(); } });
change("speed", (el) => { settings.speed = Number(el.value); seekTo(clock.time); });
on("zoom", "input", () => { settings.zoom = Number($("zoom").value); save(); });
change("practice", (el) => { settings.practice = el.value; Object.assign(score, { hit: 0, miss: 0, wrong: 0 }); refit(); });
change("wait", (el) => { settings.wait = el.checked; seekTo(clock.time); });
change("mute", (el) => { settings.mute = el.checked; });
change("engine", (el) => { settings.engine = el.value; });
change("separate", (el) => { settings.separate = el.checked; });

on("file", "change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openFile(f); });
on("demo", "click", () => { $("download").hidden = true; loadSong(demoSong(), "Demo song"); });
on("play", "click", () => setPlaying(!clock.playing));
on("restart", "click", () => seekTo(0));
on("seek", "input", () => seekTo(Number($("seek").value)));
on("midi", "click", connectMidi);
on("learn", "click", startLearn);

// drag-and-drop a file anywhere
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) openFile(f); });

// click the on-screen keys
const view = $("view");
let mouseNote = null;
view.addEventListener("pointerdown", async (e) => {
  const r = view.getBoundingClientRect();
  const m = renderer.keyAt(e.clientX - r.left, e.clientY - r.top);
  if (m === null) return;
  await audio.unlock();
  mouseNote = m;
  input._down(m, 0.7, "mouse");
});
window.addEventListener("pointerup", () => { if (mouseNote !== null) { input._up(mouseNote, "mouse"); mouseNote = null; } });

window.addEventListener("keydown", (e) => {
  if (/INPUT|SELECT/.test(e.target.tagName) && e.target.type !== "range") return;
  if (e.code === "Space") { e.preventDefault(); setPlaying(!clock.playing); }
  else if (e.key === "Home") seekTo(0);
  else if (e.key === "ArrowLeft") seekTo(clock.time - 5);
  else if (e.key === "ArrowRight") seekTo(clock.time + 5);
  else if (e.key === "Escape" && learn) { learn = null; setStatus("Range learning cancelled."); }
});

// ------------------------------------------------------------------ start

syncControls();
refit();
loadSong(demoSong(), "Demo song — open an audio or MIDI file to practice your own");
if (input.supported && navigator.permissions) {
  // reconnect silently if the user already allowed MIDI before
  navigator.permissions.query({ name: "midi" }).then((p) => { if (p.state === "granted") connectMidi(); }).catch(() => {});
}
requestAnimationFrame(frame);
window.__piano = { clock, settings, get fitted() { return fitted; }, score }; // for debugging in devtools
