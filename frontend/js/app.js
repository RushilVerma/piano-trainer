// Main app: loading songs, the playback clock, wait mode, scoring and UI wiring.
import { PRESETS, normalizeRange, parseNoteName, noteName, searchKeyboards, DEFAULT_KEYBOARD } from "./keyboard.js";
import { parseMidi, fitSong, bestOctaveShift, demoSong } from "./song.js";
import { Renderer, lowerBound } from "./renderer.js";
import { KeyboardAudio } from "./audio.js";
import { api } from "./api.js";
import { detectApp, versionLine } from "./mode.js";
import { VOICES, DEFAULT_VOICE, voiceById, stepVoice } from "./voices.js";
import { LiveInput } from "./input.js";

const $ = (id) => document.getElementById(id);
const STORE = "pianoTrainer.v1";
const HIT_WINDOW = 0.3; // seconds either side of a note that still counts as on time

const SELF_SEPARATING = ["auto", "cover_full"];
const settings = Object.assign(
  { preset: "61", low: 36, high: 96, transpose: 0, handMode: "split", split: 60, speed: 1,
    zoom: 3, practice: "", wait: false, mute: true, engine: "transkun", separate: false, level: "hard",
    instrument: "piano", keyboard: DEFAULT_KEYBOARD, voice: DEFAULT_VOICE },
  JSON.parse(localStorage.getItem(STORE) || "{}"),
);
// Transkun became the default engine: switch saved settings once (the engine can still be changed afterwards).
if (!settings.transkunDefault) Object.assign(settings, { engine: "transkun", separate: false, transkunDefault: true });
// The Yamaha PSR-F52 became the default keyboard: switch saved settings once (it can be changed afterwards).
if (!settings.psrF52Default) Object.assign(settings, { preset: "61", keyboard: DEFAULT_KEYBOARD, psrF52Default: true });
const save = () => localStorage.setItem(STORE, JSON.stringify(settings));

const renderer = new Renderer($("view"));
const audio = new KeyboardAudio(settings.voice);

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
    if (!audio.loaded) {
      const before = $("status").textContent;
      setStatus("Loading sounds…");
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
  if (src !== "midi") audio.attack(m, velocity); // a real keyboard makes its own sound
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
  catch (e) { setStatus(e.message, true); setLearnMsg(e.message); }
}

async function startLearn() {
  if (!midiConnected) await connectMidi();
  learn = { step: 0 };
  setLearnMsg("Press the LOWEST key on your keyboard… (or type it into the custom range boxes)");
}

function learnStep(m) {
  if (learn.step === 0) {
    learn = { step: 1, low: m };
    setLearnMsg(`Lowest key: ${noteName(m)}. Now press the HIGHEST key…`);
  } else {
    const r = normalizeRange(learn.low, m);
    learn = null;
    Object.assign(settings, { preset: "custom", low: r.low, high: r.high, keyboard: "" });
    syncControls(); save(); refit();
    setLearnMsg(`Keyboard set to ${noteName(r.low)}–${noteName(r.high)} (${r.high - r.low + 1} keys).`);
  }
}

// ------------------------------------------------------------------ loading songs

function setStatus(msg, err = false) {
  $("status").textContent = msg;
  $("status").classList.toggle("err", err);
}

function loadSong(parsed, label, show = true) {
  setPlaying(false);
  if (show) showPage("play");
  song = parsed;
  clock.time = 0;
  Object.assign(score, { hit: 0, miss: 0, wrong: 0 });
  refit();
  const first = fitted.notes[0]?.time ?? 0;
  setStatus(`${label} · ${fmt(fitted.duration)} · ${song.trackCount} track(s)`
    + (first > 5 ? ` · silent until the first note at ${fmt(first)}` : ""));
}

// ------------------------------------------------------------------ pages

const pages = { search: $("pageSearch"), loading: $("pageLoading"), play: $("pagePlay") };
let page = "search";

function showPage(name) {
  page = name;
  for (const [key, el] of Object.entries(pages)) el.hidden = key !== name;
  if (name !== "play") setPlaying(false);
  else renderer.resize(); // the canvas was hidden: size it now, before the next frame draws
  if (name === "search") $("q").focus();
}

function setLearnMsg(msg) { $("learnMsg").textContent = msg; }


// ------------------------------------------------------------------ search (page 1)

const instrument = () => settings.instrument.trim();

function renderInstrumentChip() {
  $("instChip").textContent = instrument() || "no instrument";
  $("instChip").hidden = !instrument();
  $("instEcho").textContent = instrument() || "…";
}

function searchMsg(msg, err = false) {
  $("searchMsg").textContent = msg;
  $("searchMsg").classList.toggle("err", err);
}

async function apiError(res) {
  let detail = res.statusText;
  try { detail = (await res.json()).detail || detail; } catch {}
  return new Error(detail);
}

const serverDown = (e) => e instanceof TypeError
  ? "Can't reach the Piano Trainer program. Is its window still open? Start it again with Start Piano Trainer.bat."
  : e.message;

function durationText(sec) {
  return sec ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}` : "";
}

async function runSearch(text) {
  text = text.trim();
  if (!text) return;
  $("results").replaceChildren();
  searchMsg("Searching…");
  $("searchBtn").disabled = true;
  try {
    const res = await api(`/api/search?${new URLSearchParams({ q: text, instrument: instrument() })}`);
    if (!res.ok) throw await apiError(res);
    const { query, results } = await res.json();
    searchMsg(results.length ? `Results for “${query}”` : `Nothing found for “${query}”.`);
    for (const item of results) {
      const li = document.createElement("li");
      li.className = "result";
      li.tabIndex = 0;
      const img = Object.assign(document.createElement("img"), { src: item.thumbnail, alt: "", loading: "lazy" });
      const box = document.createElement("div");
      const t = Object.assign(document.createElement("div"), { className: "t", textContent: item.title });
      const m = Object.assign(document.createElement("div"), { className: "m",
        textContent: [item.channel, durationText(item.duration)].filter(Boolean).join(" · ") });
      box.append(t, m);
      const go = Object.assign(document.createElement("span"), { className: "go", textContent: "Play this →" });
      li.append(img, box, go);
      const pick = () => startYoutube(item);
      li.addEventListener("click", pick);
      li.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      $("results").append(li);
    }
  } catch (e) {
    searchMsg(serverDown(e), true);
  } finally {
    $("searchBtn").disabled = false;
  }
}

// ------------------------------------------------------------------ loading page (1.5)

let run = null; // the song being prepared: { cancelled, jobId }

const engineLabel = () => settings.engine === "auto" ? "Listening to the song and writing the piano notes"
  : settings.engine === "cover_full" ? "Listening to the song and writing a piano cover"
  : settings.separate ? "Isolating the piano and writing the notes" : "Writing the piano notes";

function showLoading(title, thumb, { download }) {
  $("loadTitle").textContent = title;
  $("loadThumb").hidden = !thumb;
  if (thumb) $("loadThumb").src = thumb;
  $("txLbl").textContent = engineLabel();
  $("txBar").className = "bar-fill indeterminate";
  $("txBar").style.width = "";
  $("stepDl").hidden = !download;
  $("loadErr").hidden = true;
  $("loadBack").hidden = true;
  $("loadCancel").hidden = false;
  setSteps({ stage: "queued", download: 0, elapsed: 0 });
  showPage("loading");
}

function setSteps({ stage, download, elapsed }) {
  const dl = stage === "queued" || stage === "downloading";
  const tx = stage === "transcribing";
  $("stepDl").className = "step " + (dl ? "active" : "done");
  $("stepTx").className = "step " + (tx ? "active" : stage === "done" ? "done" : "");
  $("dlBar").style.width = `${Math.round((dl ? download : 1) * 100)}%`;
  $("dlPct").textContent = dl && stage === "downloading" ? `${Math.round(download * 100)}%` : dl ? "" : "done";
  $("txTime").textContent = tx ? `${Math.round(elapsed)}s` : "";
  $("loadNote").textContent = tx && elapsed > 20 ? "The first run also downloads the models, which can take a few minutes." : "";
}

function loadingFailed(message, failedAt = "") {
  $("loadErr").textContent = message;
  $("loadErr").hidden = false;
  $("loadBack").hidden = false;
  $("loadCancel").hidden = true;
  // Mark the step that broke; the one before it finished, the one after never started.
  const inDownload = failedAt === "downloading" || failedAt === "queued";
  $("stepDl").className = "step " + (inDownload ? "failed" : "done");
  $("stepTx").className = "step " + (inDownload ? "" : "failed");
  $("dlPct").textContent = inDownload ? "failed" : "done";
  $("txTime").textContent = inDownload ? "" : "failed";
  $("loadNote").textContent = "";
}

function finishSong(blob, used, name, { engine, separate }) {
  return blob.arrayBuffer().then((buf) => {
    const how = used === "cover_full" ? "piano cover, singing detected"
      : engine === "auto" ? "isolated piano with Transkun, no singing detected" : used;
    loadSong(parseMidi(buf), `${name} (${how})`);
    if (used !== "cover_full" && (separate || engine === "auto") && fitted.total < fitted.duration) { // under 1 note/s
      const fix = engine === "auto" ? "Set Engine to Transkun in Settings, leave “Isolate piano” unticked" : "Untick it";
      setStatus(`“Isolate piano” found only ${fitted.total} notes, so there will be long silences. `
        + `${fix} and open the song again.`, true);
    }
    offerMidi(blob, name);
  });
}

/** Show the "Download MIDI" button for the song that was just opened. */
function offerMidi(blob, name) {
  const a = $("download");
  if (a.href) URL.revokeObjectURL(a.href);
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/[\\/:*?"<>|]+/g, "_").replace(/\.[^.]+$/, "") + ".mid";
  a.hidden = false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run a song job: `begin()` makes the POST that starts it; then poll until it is done and open the song.
 * Used for YouTube songs and for uploaded audio files alike.
 */
async function runJob(begin, label, thumb, { download, opts, fallbackName }) {
  const mine = run = { cancelled: false, jobId: null };
  showLoading(label, thumb, { download });
  try {
    let res = await begin();
    if (!res.ok) throw await apiError(res);
    mine.jobId = (await res.json()).id;
    while (!mine.cancelled) {
      await sleep(500);
      res = await api(`/api/jobs/${mine.jobId}`);
      if (!res.ok) throw await apiError(res);
      const job = await res.json();
      if (mine.cancelled) return;
      if (job.title) $("loadTitle").textContent = job.title;
      setSteps(job);
      if (job.stage === "error") { loadingFailed(job.error, job.failed_at); return; }
      if (job.stage === "cancelled") return;
      if (job.stage === "done") {
        res = await api(`/api/jobs/${mine.jobId}/midi`);
        if (!res.ok) throw await apiError(res);
        await finishSong(await res.blob(), res.headers.get("X-Engine"), job.title || fallbackName, opts);
        return;
      }
    }
  } catch (e) {
    if (mine.cancelled) return;
    loadingFailed(serverDown(e));
  }
}

const currentOpts = () => ({ engine: settings.engine, separate: settings.separate && !SELF_SEPARATING.includes(settings.engine) });

function startYoutube(item) {
  const opts = currentOpts();
  return runJob(() => api("/api/jobs", { method: "POST", json: { video_id: item.id, ...opts } }),
    item.title, item.thumbnail, { download: true, opts, fallbackName: item.title });
}

async function openFile(file) {
  const isMidi = /\.midi?$/i.test(file.name);
  $("download").hidden = true;
  if (isMidi) {
    try { loadSong(parseMidi(await file.arrayBuffer()), file.name); }
    catch (e) { searchMsg(`Could not read MIDI: ${e.message}`, true); }
    return;
  }
  if (mode === "web") return transcribeInBrowser(file);
  const opts = currentOpts();
  const form = new FormData();
  form.append("file", file);
  form.append("engine", opts.engine);
  form.append("separate", opts.separate ? "true" : "false");
  return runJob(() => api("/api/jobs/file", { method: "POST", body: form }),
    file.name, null, { download: false, opts, fallbackName: file.name });
}

// ------------------------------------------------------------------ website: transcribe in the browser

function setTxProgress(p) {
  const bar = $("txBar");
  bar.className = "bar-fill determinate";
  bar.style.width = `${Math.round(p * 100)}%`;
}

async function transcribeInBrowser(file) {
  const mine = run = { cancelled: false, jobId: null };
  showLoading(file.name, null, { download: false });
  $("txLbl").textContent = "Listening and writing the notes on your device";
  $("loadNote").textContent = "Loading the transcription engine…";
  const started = performance.now();
  const tick = setInterval(() => setSteps({ stage: "transcribing", download: 1, elapsed: (performance.now() - started) / 1000 }), 500);
  try {
    let engine;
    try { engine = await import("./webtranscribe.js"); }
    catch { throw new Error("Couldn't load the transcription engine. Check your internet connection and try again."); }
    const { song: parsed, midiBlob } = await engine.transcribeInBrowser(file, (p) => { if (!mine.cancelled) setTxProgress(p); });
    if (mine.cancelled) return;
    if (!parsed.notes.length) throw new Error("No notes were found in that audio. Is it music?");
    loadSong(parsed, `${file.name} (Basic Pitch, in your browser)`);
    offerMidi(midiBlob, file.name);
  } catch (e) {
    if (!mine.cancelled) loadingFailed(e.message);
  } finally {
    clearInterval(tick);
  }
}

function cancelRun() {
  if (run) {
    run.cancelled = true;
    if (run.jobId) api(`/api/jobs/${run.jobId}`, { method: "DELETE" }).catch(() => {});
  }
  run = null;
  showPage("search");
}

// ------------------------------------------------------------------ render loop

const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
let lastTs = performance.now();
let lastUi = 0;

function frame(ts) {
  const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
  lastTs = ts;
  requestAnimationFrame(frame); // first, so one failed frame does not stop the loop
  if (page !== "play") return; // canvas is hidden (zero size): nothing to draw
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
  $("instrument").value = settings.instrument;
  $("voice").value = voiceById(settings.voice).id;
  if (document.activeElement !== $("kbSearch")) $("kbSearch").value = settings.keyboard;
  renderInstrumentChip();
  $("separate").checked = settings.separate && !SELF_SEPARATING.includes(settings.engine);
  $("separate").disabled = SELF_SEPARATING.includes(settings.engine);
}

for (const [key, p] of PRESETS) $("preset").add(new Option(p.label, key));
for (const v of VOICES) $("voice").add(new Option(v.label, v.id));

const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
const change = (id, fn) => on(id, "change", () => { fn($(id)); syncControls(); save(); });

change("level", (el) => { settings.level = el.value; Object.assign(score, { hit: 0, miss: 0, wrong: 0 }); refit(); });
change("preset", (el) => { settings.preset = el.value; settings.keyboard = ""; refit(); });
for (const id of ["low", "high"]) {
  change(id, (el) => {
    const m = parseNoteName(el.value);
    el.classList.toggle("bad", m === null);
    if (m === null) return;
    settings[id] = m;
    const r = normalizeRange(settings.low, settings.high);
    Object.assign(settings, r, { keyboard: "" });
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
async function chooseVoice(id) {
  settings.voice = audio.setVoice(id);
  syncControls(); save();
  await audio.unlock();
  audio.preview(); // hear it straight away, like turning the voice dial
}
on("voice", "change", () => chooseVoice($("voice").value));
on("voicePrev", "click", () => chooseVoice(stepVoice(settings.voice, -1)));
on("voiceNext", "click", () => chooseVoice(stepVoice(settings.voice, 1)));
change("separate", (el) => { settings.separate = el.checked; });

on("file", "change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openFile(f); });
const openDemo = () => { $("download").hidden = true; loadSong(demoSong(), "Demo song"); };
on("demo", "click", openDemo);
on("demoWeb", "click", openDemo);
on("searchForm", "submit", (e) => { e.preventDefault(); runSearch($("q").value); });
on("backSearch", "click", () => showPage("search"));
on("loadCancel", "click", cancelRun);
on("loadBack", "click", cancelRun);

// ---- settings dialog
document.querySelectorAll(".gear").forEach((b) => b.addEventListener("click", () => $("settings").showModal()));
on("settingsClose", "click", () => $("settings").close());
$("settings").addEventListener("close", () => { learn = null; setLearnMsg(""); });
$("settings").addEventListener("click", (e) => { if (e.target === $("settings")) $("settings").close(); }); // backdrop
on("instrument", "input", () => { settings.instrument = $("instrument").value; save(); renderInstrumentChip(); });

// ---- keyboard model search (combobox)
let kbHits = [];
let kbSel = 0;
function renderKbList() {
  const list = $("kbList");
  list.replaceChildren();
  if (!kbHits.length) {
    list.append(Object.assign(document.createElement("li"), { className: "none", textContent: "No match: pick a key count below" }));
  }
  kbHits.forEach((m, i) => {
    const li = document.createElement("li");
    li.className = i === kbSel ? "sel" : "";
    li.setAttribute("role", "option");
    li.append(m.name, Object.assign(document.createElement("span"), { textContent: `${m.keys} keys` }));
    li.addEventListener("mousedown", (e) => { e.preventDefault(); pickKeyboard(m); });
    list.append(li);
  });
  list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}
function openKbList() {
  kbHits = searchKeyboards($("kbSearch").value === settings.keyboard ? "" : $("kbSearch").value);
  kbSel = 0;
  renderKbList();
  $("kbList").hidden = false;
  $("kbSearch").setAttribute("aria-expanded", "true");
}
function closeKbList() {
  $("kbList").hidden = true;
  $("kbSearch").setAttribute("aria-expanded", "false");
  $("kbSearch").value = settings.keyboard;
}
function pickKeyboard(m) {
  settings.preset = String(m.keys);
  settings.keyboard = m.name;
  $("kbSearch").value = m.name;
  closeKbList();
  syncControls(); save(); refit();
}
on("kbSearch", "focus", openKbList);
on("kbSearch", "input", () => { kbHits = searchKeyboards($("kbSearch").value); kbSel = 0; renderKbList(); $("kbList").hidden = false; });
on("kbSearch", "blur", closeKbList);
on("kbSearch", "keydown", (e) => {
  if (e.key === "ArrowDown") { kbSel = Math.min(kbSel + 1, kbHits.length - 1); renderKbList(); e.preventDefault(); }
  else if (e.key === "ArrowUp") { kbSel = Math.max(kbSel - 1, 0); renderKbList(); e.preventDefault(); }
  else if (e.key === "Enter") { if (kbHits[kbSel]) pickKeyboard(kbHits[kbSel]); e.preventDefault(); }
  else if (e.key === "Escape" && !$("kbList").hidden) { closeKbList(); e.stopPropagation(); e.preventDefault(); }
});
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
  if (page !== "play" || $("settings").open) return;
  if (e.code === "Space") { e.preventDefault(); setPlaying(!clock.playing); }
  else if (e.key === "Home") seekTo(0);
  else if (e.key === "ArrowLeft") seekTo(clock.time - 5);
  else if (e.key === "ArrowRight") seekTo(clock.time + 5);
});

// ------------------------------------------------------------------ start

// The same page is the desktop app (a backend is serving it) or the website (static files only).
const { mode, version: appVersion } = await detectApp();
document.body.dataset.mode = mode;
const siteConfig = window.PIANO_CONFIG || {};
for (const a of document.querySelectorAll(".downloadApp")) a.href = siteConfig.downloadUrl || "#";
for (const s of document.querySelectorAll(".dlver")) s.textContent = siteConfig.version ? ` (v${siteConfig.version})` : "";
$("versionLine").textContent = versionLine(mode, appVersion, siteConfig.version);

syncControls();
refit();
loadSong(demoSong(), "Demo song", false); // ready behind the scenes: the app opens on the search page
showPage("search");
if (input.supported && navigator.permissions) {
  // reconnect silently if the user already allowed MIDI before
  navigator.permissions.query({ name: "midi" }).then((p) => { if (p.state === "granted") connectMidi(); }).catch(() => {});
}
requestAnimationFrame(frame);
window.__piano = { clock, settings, get fitted() { return fitted; }, get song() { return song; }, score, audio, mode }; // for debugging in devtools
