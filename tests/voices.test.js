// Run: node --test tests
import test from "node:test";
import assert from "node:assert/strict";
import { VOICES, DEFAULT_VOICE, voiceById, stepVoice } from "../frontend/js/voices.js";
import { KEYBOARD_MODELS, DEFAULT_KEYBOARD, PRESETS, searchKeyboards } from "../frontend/js/keyboard.js";

test("voice ids and labels are unique, and there is a choice of voices", () => {
  assert.ok(VOICES.length >= 8);
  assert.equal(new Set(VOICES.map((v) => v.id)).size, VOICES.length);
  assert.equal(new Set(VOICES.map((v) => v.label)).size, VOICES.length);
});

test("every voice is either the sampler or a synth with settings", () => {
  for (const v of VOICES) {
    assert.ok(v.sampler || (typeof v.voice === "string" && v.options?.envelope), `${v.id} is incomplete`);
    if (v.voice) assert.ok(["Synth", "FMSynth"].includes(v.voice), `${v.id}: unknown synth ${v.voice}`);
    if (v.filter !== undefined) assert.ok(v.filter > 100 && v.filter < 20000, `${v.id}: odd filter`);
    assert.ok(v.gain <= 0 && v.gain >= -20, `${v.id}: gain ${v.gain}`);
    if (v.options?.envelope) for (const k of ["attack", "decay", "sustain", "release"]) assert.ok(v.options.envelope[k] >= 0, `${v.id} ${k}`);
  }
});

test("the default voice exists, unknown ids fall back to it", () => {
  assert.equal(voiceById(DEFAULT_VOICE).id, DEFAULT_VOICE);
  assert.equal(voiceById("nope").id, DEFAULT_VOICE);
  assert.equal(voiceById(undefined).id, DEFAULT_VOICE);
});

test("stepVoice moves one voice and wraps around", () => {
  const first = VOICES[0].id, second = VOICES[1].id, last = VOICES[VOICES.length - 1].id;
  assert.equal(stepVoice(first, 1), second);
  assert.equal(stepVoice(second, -1), first);
  assert.equal(stepVoice(first, -1), last);
  assert.equal(stepVoice(last, 1), first);
  assert.equal(stepVoice("nope", 1), second); // unknown counts as the first
});

test("the default keyboard is the Yamaha PSR-F52 with 61 keys", () => {
  assert.equal(DEFAULT_KEYBOARD, "Yamaha PSR-F52");
  const m = KEYBOARD_MODELS.find((k) => k.name === DEFAULT_KEYBOARD);
  assert.equal(m?.keys, 61);
  assert.ok(PRESETS.has(String(m.keys)));
  assert.deepEqual(searchKeyboards("psr f52").map((k) => k.name), [DEFAULT_KEYBOARD]);
});
