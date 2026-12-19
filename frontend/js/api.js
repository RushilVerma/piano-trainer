// Talking to the backend. Only the desktop app has one; the website has no server.

/** Like fetch, plus `init.json`: an object to send as a JSON body. */
export function api(path, init = {}) {
  const { json, ...rest } = init;
  if (json === undefined) return fetch(path, rest);
  return fetch(path, { ...rest, headers: { ...rest.headers, "Content-Type": "application/json" }, body: JSON.stringify(json) });
}
