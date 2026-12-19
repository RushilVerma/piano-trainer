// Request routing, kept free of Cloudflare-only imports so Node can test it.
//   /api/auth     answered here (checks the token without waking the container)
//   /api/*        token check, then forwarded to the backend container
//   anything else static files (the web page); normally served before the Worker runs
import { checkAccess, json } from "./access.js";

export async function handle(request, env) {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/auth") {
    return checkAccess(request, env) || json(200, { ok: true, required: true });
  }
  if (pathname.startsWith("/api/")) {
    const denied = checkAccess(request, env);
    if (denied) return denied;
    // One backend container for everyone: jobs live in its memory, so all requests must reach the same one.
    return env.BACKEND.getByName("main").fetch(request);
  }
  return env.ASSETS.fetch(request);
}
