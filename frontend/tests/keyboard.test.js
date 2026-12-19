// Run: node --test frontend/tests
import test from "node:test";
import assert from "node:assert/strict";
import { searchKeyboards, KEYBOARD_MODELS, PRESETS } from "../js/keyboard.js";

test("every model points at a real key preset", () => {
  for (const m of KEYBOARD_MODELS) assert.ok(PRESETS.has(String(m.keys)), `${m.name}: ${m.keys} keys`);
});

test("model names are unique", () => {
  assert.equal(new Set(KEYBOARD_MODELS.map((m) => m.name)).size, KEYBOARD_MODELS.length);
});

test("search matches every word, ignoring case and punctuation", () => {
  assert.deepEqual(searchKeyboards("yamaha p125").map((m) => m.name), ["Yamaha P-125"]); // the hyphen is optional
  assert.deepEqual(searchKeyboards("YAMAHA p-125").map((m) => m.name), ["Yamaha P-125"]);
  assert.deepEqual(searchKeyboards("ct s300").map((m) => m.name), ["Casio CT-S300"]);
});

test("search by key count", () => {
  const hits = searchKeyboards("61");
  assert.ok(hits.length > 3 && hits.every((m) => m.keys === 61 || m.name.includes("61")));
});

test("empty search lists models, no match gives nothing", () => {
  assert.ok(searchKeyboards("").length > 10);
  assert.equal(searchKeyboards("zzzz").length, 0);
});
