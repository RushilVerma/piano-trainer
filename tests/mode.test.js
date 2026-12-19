// Run: node --test tests
import test from "node:test";
import assert from "node:assert/strict";
import { detectMode } from "../frontend/js/mode.js";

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
