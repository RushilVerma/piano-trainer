// Is this page served by the desktop app (a backend answers /health), or is it the website
// (static files only)? The two modes share one page and differ in what they offer.

/** Returns "desktop" or "web". Any failure (no backend, a 404, an HTML fallback page) means "web". */
export async function detectMode(fetchFn = fetch, timeoutMs = 2500) {
  // The timeout is enforced here, not left to fetch: a server that accepts the connection and then
  // says nothing must not leave the page stuck on its start screen.
  const abort = new AbortController();
  let timer;
  const timedOut = new Promise((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error("timeout")); }, timeoutMs); });
  try {
    const answer = (async () => {
      const res = await fetchFn("/health", { signal: abort.signal, cache: "no-store" });
      if (!res.ok) return "web";
      const info = await res.json();
      return info && info.app === "piano-trainer" ? "desktop" : "web";
    })();
    answer.catch(() => {}); // if the timeout wins, a late failure here must not be reported as unhandled
    return await Promise.race([answer, timedOut]);
  } catch {
    return "web";
  } finally {
    clearTimeout(timer);
  }
}
