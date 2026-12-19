// The access gate. Runs in the Worker, before the (paid) container is ever started.

const encoder = new TextEncoder();

/** Compare two strings without stopping at the first difference. */
export function safeEqual(a, b) {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

/** Returns null when the request may go on, otherwise the response to send back. */
export function checkAccess(request, env) {
  const expected = env.ACCESS_TOKEN;
  if (!expected) {
    // Fail closed: a deployment without a token would be open to everyone.
    return json(503, { detail: "This server has no ACCESS_TOKEN set, so it refuses every request. Set one with: npx wrangler secret put ACCESS_TOKEN" });
  }
  const given = request.headers.get("X-Access-Token") || "";
  if (!given) return json(401, { detail: "This server needs an access token. Enter it in Settings." });
  if (!safeEqual(given, expected)) return json(401, { detail: "Wrong access token." });
  return null;
}
