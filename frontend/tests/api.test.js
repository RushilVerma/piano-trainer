// Run: node --test frontend/tests
import test from "node:test";
import assert from "node:assert/strict";
import { createApi, AuthError } from "../js/api.js";

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const noSleep = () => Promise.resolve();

function make(responses, opts = {}) {
  const calls = [];
  const fetch = async (path, init) => { calls.push({ path, init }); return responses.shift(); };
  const waits = [];
  const api = createApi({ fetch, getToken: () => opts.token ?? "", onWaiting: (n) => waits.push(n), sleep: noSleep, ...opts });
  return { api, calls, waits };
}

test("sends the access token only when there is one", async () => {
  let t = make([json(200, {})], { token: "s3cret" });
  await t.api("/api/x");
  assert.equal(t.calls[0].init.headers.get("X-Access-Token"), "s3cret");
  t = make([json(200, {})], { token: "" });
  await t.api("/api/x");
  assert.equal(t.calls[0].init.headers.has("X-Access-Token"), false);
});

test("json option becomes a JSON body with the right header, and is not passed on to fetch", async () => {
  const t = make([json(200, {})]);
  await t.api("/api/jobs", { method: "POST", json: { video_id: "abc" } });
  const init = t.calls[0].init;
  assert.equal(init.body, '{"video_id":"abc"}');
  assert.equal(init.headers.get("Content-Type"), "application/json");
  assert.equal(init.method, "POST");
  assert.equal("json" in init, false);
});

test("a 401 becomes an AuthError carrying the server's message", async () => {
  const t = make([json(401, { detail: "Wrong access token." })]);
  await assert.rejects(t.api("/api/x"), (e) => e instanceof AuthError && e.message === "Wrong access token.");
});

test("retries while the container is starting, telling the page about it", async () => {
  const starting = () => json(503, { detail: "starting" }, { "X-Container": "starting" });
  const t = make([starting(), starting(), json(200, { ok: true })]);
  const res = await t.api("/api/search?q=x");
  assert.equal(res.status, 200);
  assert.equal(t.calls.length, 3);
  assert.deepEqual(t.waits, [1, 2]);
});

test("gives up retrying after the set number of attempts and returns the 503", async () => {
  const starting = () => json(503, { detail: "starting" }, { "X-Container": "starting" });
  const t = make([starting(), starting(), starting()], { startAttempts: 3 });
  const res = await t.api("/api/x");
  assert.equal(res.status, 503);
  assert.equal(t.calls.length, 3);
});

test("other errors, and a 503 from somewhere else, are returned as they are", async () => {
  let t = make([json(429, { detail: "busy" })]);
  assert.equal((await t.api("/api/x")).status, 429);
  t = make([json(503, { detail: "down" })]);
  assert.equal((await t.api("/api/x")).status, 503);
  assert.equal(t.calls.length, 1);
});
