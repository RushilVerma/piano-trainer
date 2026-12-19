// Talking to the server. Two things only matter when the app runs on Cloudflare:
//  - every request carries the access token (the Worker rejects requests without it), and
//  - the first request after a quiet spell finds the backend container asleep: the Worker answers
//    503 + "X-Container: starting" and we try again until it is up.
// Written as a factory so it can be tested with a fake fetch.

export class AuthError extends Error {}

const TOKEN_KEY = "pianoTrainer.token";
export const getToken = () => localStorage.getItem(TOKEN_KEY) || "";
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

/**
 * options: { fetch, getToken, onWaiting(attempt), sleep(ms), startAttempts, startDelay }
 * Returns api(path, init): like fetch, plus `init.json` (sent as a JSON body).
 */
export function createApi({ fetch: doFetch, getToken: token, onWaiting = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  startAttempts = 12, startDelay = 4000 }) {
  return async function api(path, init = {}) {
    const headers = new Headers(init.headers || {});
    const t = token();
    if (t) headers.set("X-Access-Token", t);
    let body = init.body;
    if (init.json !== undefined) { headers.set("Content-Type", "application/json"); body = JSON.stringify(init.json); }
    const { json, ...rest } = init;

    for (let attempt = 1; ; attempt++) {
      const res = await doFetch(path, { ...rest, headers, body });
      if (res.status === 401) {
        let detail = "";
        try { detail = (await res.json()).detail; } catch {}
        throw new AuthError(detail || "This server needs an access token.");
      }
      if (res.status === 503 && res.headers.get("X-Container") === "starting" && attempt < startAttempts) {
        onWaiting(attempt);
        await res.body?.cancel();
        await sleep(startDelay);
        continue;
      }
      return res;
    }
  };
}
