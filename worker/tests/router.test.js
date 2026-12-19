// Run: node --test worker/tests
import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../router.js";
import { safeEqual, checkAccess } from "../access.js";

function fakeEnv(...args) {
  const token = args.length ? args[0] : "s3cret"; // fakeEnv(undefined) must mean "no token", not the default
  const seen = { backend: [], assets: [], names: [] };
  return {
    seen,
    ACCESS_TOKEN: token,
    BACKEND: { getByName(name) { seen.names.push(name); return { fetch: async (req) => { seen.backend.push(req); return new Response("from container", { status: 200 }); } }; } },
    ASSETS: { fetch: async (req) => { seen.assets.push(req); return new Response("a web page"); } },
  };
}
const req = (path, headers = {}, init = {}) => new Request(`https://piano.example.dev${path}`, { headers, ...init });

test("a request without a token is refused and never reaches the container", async () => {
  const env = fakeEnv();
  const res = await handle(req("/api/search?q=x"), env);
  assert.equal(res.status, 401);
  assert.match((await res.json()).detail, /access token/i);
  assert.equal(env.seen.backend.length, 0);
});

test("a wrong token is refused", async () => {
  const env = fakeEnv();
  const res = await handle(req("/api/jobs", { "X-Access-Token": "nope" }, { method: "POST" }), env);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).detail, "Wrong access token.");
  assert.equal(env.seen.backend.length, 0);
});

test("the right token is forwarded to the one backend container named main", async () => {
  const env = fakeEnv();
  const res = await handle(req("/api/jobs/abc", { "X-Access-Token": "s3cret" }), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "from container");
  assert.deepEqual(env.seen.names, ["main"]);
  assert.equal(new URL(env.seen.backend[0].url).pathname, "/api/jobs/abc");
});

test("with no ACCESS_TOKEN configured everything is refused (fail closed), even a request that sends one", async () => {
  for (const token of [undefined, ""]) {
    const env = fakeEnv(token);
    for (const path of ["/api/search", "/api/auth"]) {
      const res = await handle(req(path, { "X-Access-Token": "anything" }), env);
      assert.equal(res.status, 503, path);
      assert.match((await res.json()).detail, /ACCESS_TOKEN/);
      assert.notEqual(res.headers.get("X-Container"), "starting", "must not look like a container that is waking up");
    }
    assert.equal(env.seen.backend.length, 0);
  }
});

test("/api/auth checks the token without touching the container", async () => {
  const env = fakeEnv();
  assert.equal((await handle(req("/api/auth"), env)).status, 401);
  const ok = await handle(req("/api/auth", { "X-Access-Token": "s3cret" }), env);
  assert.deepEqual(await ok.json(), { ok: true, required: true });
  assert.equal(env.seen.backend.length, 0);
});

test("other paths are the web page", async () => {
  const env = fakeEnv();
  const res = await handle(req("/js/app.js"), env);
  assert.equal(await res.text(), "a web page");
  assert.equal(env.seen.assets.length, 1);
  assert.equal(env.seen.backend.length, 0);
});

test("a path that merely starts with api is not an API path", async () => {
  const env = fakeEnv();
  await handle(req("/apiary.html"), env);
  assert.equal(env.seen.assets.length, 1);
  assert.equal(env.seen.backend.length, 0);
});

test("safeEqual", () => {
  assert.ok(safeEqual("abc", "abc"));
  assert.ok(!safeEqual("abc", "abd"));
  assert.ok(!safeEqual("abc", "abcd"));
  assert.ok(!safeEqual("", "abc"));
  assert.ok(!safeEqual("abc", ""));
  assert.ok(safeEqual("pässwörd", "pässwörd"));
  assert.ok(!safeEqual("pässwörd", "passwörd"));
});

test("checkAccess answers are JSON that the page can read, and are never cached", async () => {
  const res = checkAccess(req("/api/x"), { ACCESS_TOKEN: "t" });
  assert.equal(res.headers.get("Content-Type"), "application/json");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
});
