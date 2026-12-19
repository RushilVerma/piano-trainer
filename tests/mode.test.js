// Run: node --test tests
import test from "node:test";
import assert from "node:assert/strict";
import { detectApp, detectMode, versionLine } from "../frontend/js/mode.js";

const answer = (status, body, headers = {}) => async () => new Response(body, { status, headers });

test("a backend that identifies itself means the desktop app", async () => {
  assert.equal(await detectMode(answer(200, JSON.stringify({ ok: true, app: "piano-trainer" }))), "desktop");
});

test("a 404 from a static host means the website", async () => {
  assert.equal(await detectMode(answer(404, "Not found")), "web");
});

test("a site that answers every path with its own page (200 + HTML) is still the website", async () => {
  assert.equal(await detectMode(answer(200, "<!DOCTYPE html><html></html>", { "Content-Type": "text/html" })), "web");
});

test("some other service's JSON is not the desktop app", async () => {
  assert.equal(await detectMode(answer(200, JSON.stringify({ ok: true }))), "web");
  assert.equal(await detectMode(answer(200, "null")), "web");
});

test("no backend at all (network error, timeout) means the website", async () => {
  assert.equal(await detectMode(async () => { throw new TypeError("Failed to fetch"); }), "web");
  const started = Date.now();
  assert.equal(await detectMode(() => new Promise(() => {}), 50), "web"); // never answers, ignores the abort signal: gives up
  assert.ok(Date.now() - started < 1000);
});

test("asks for /health without using a cached answer", async () => {
  let seen;
  await detectMode(async (url, init) => { seen = { url, cache: init.cache }; return new Response("{}"); });
  assert.deepEqual(seen, { url: "/health", cache: "no-store" });
});

test("the backend's version is reported with the mode", async () => {
  const info = await detectApp(answer(200, JSON.stringify({ ok: true, app: "piano-trainer", version: "1.2.3" })));
  assert.deepEqual(info, { mode: "desktop", version: "1.2.3" });
});

test("an older backend without a version is still the desktop app", async () => {
  assert.deepEqual(await detectApp(answer(200, JSON.stringify({ ok: true, app: "piano-trainer" }))), { mode: "desktop", version: "" });
  assert.deepEqual(await detectApp(answer(200, JSON.stringify({ app: "piano-trainer", version: 7 }))), { mode: "desktop", version: "" });
});

test("the website has no app version of its own", async () => {
  assert.deepEqual(await detectApp(answer(404, "")), { mode: "web", version: "" });
});

test("the version line says which version is running, or which the website offers", () => {
  assert.equal(versionLine("desktop", "1.0.0", "1.0.0"), "Piano Trainer v1.0.0 (desktop app)");
  assert.equal(versionLine("desktop", "", "1.0.0"), "Piano Trainer (desktop app)");
  assert.equal(versionLine("web", "", "1.0.0"), "Piano Trainer website. Latest desktop app: v1.0.0");
  assert.equal(versionLine("web", "", undefined), "Piano Trainer website");
});
