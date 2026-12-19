// Is this page served by the desktop app (a backend answers /health), or is it the website
// (static files only)? The two modes share one page and differ in what they offer.

/** Returns {mode: "desktop" | "web", version}. Any failure (no backend, a 404, an HTML fallback page) means
 *  "web"; `version` is the backend's own version when there is one, else "". */
export async function detectApp(fetchFn = fetch, timeoutMs = 2500) {
  // The timeout is enforced here, not left to fetch: a server that accepts the connection and then
  // says nothing must not leave the page stuck on its start screen.
  const abort = new AbortController();
  let timer;
  const timedOut = new Promise((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error("timeout")); }, timeoutMs); });
  try {
    const answer = (async () => {
      const res = await fetchFn("/health", { signal: abort.signal, cache: "no-store" });
      if (!res.ok) return { mode: "web", version: "" };
      const info = await res.json();
      if (!info || info.app !== "piano-trainer") return { mode: "web", version: "" };
      return { mode: "desktop", version: typeof info.version === "string" ? info.version : "" };
    })();
    answer.catch(() => {}); // if the timeout wins, a late failure here must not be reported as unhandled
    return await Promise.race([answer, timedOut]);
  } catch {
    return { mode: "web", version: "" };
  } finally {
    clearTimeout(timer);
  }
}

/** Returns "desktop" or "web". */
export async function detectMode(fetchFn = fetch, timeoutMs = 2500) {
  return (await detectApp(fetchFn, timeoutMs)).mode;
}

/** The version line shown in Settings. `latest` is the desktop app version the website offers. */
export function versionLine(mode, appVersion, latest) {
  if (mode === "desktop") return appVersion ? `Piano Trainer v${appVersion} (desktop app)` : "Piano Trainer (desktop app)";
  return latest ? `Piano Trainer website. Latest desktop app: v${latest}` : "Piano Trainer website";
}
