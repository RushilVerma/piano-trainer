// Cloudflare Worker: serves the web page, checks the access token, and runs the Python backend in a
// Cloudflare Container. Follows the "Durable Object Container API" in the Cloudflare docs.
import { DurableObject } from "cloudflare:workers";
import { handle } from "./router.js";
import { json } from "./access.js";

const PORT = 8000;
const DEFAULT_SLEEP_MINUTES = 10; // the container stops this long after the last request (you stop paying)
const READY_ATTEMPTS = 40; // about a minute of waiting per request; the browser then asks again

// 4 vCPU, 12 GiB, 20 GB: the largest size Cloudflare allows by default. Songs need the memory (Demucs).
const INSTANCE = "standard-4";

export class PianoBackend extends DurableObject {
  starting;
  monitoring;

  constructor(ctx, env) {
    super(ctx, env);
    if (ctx.container?.running) {
      // The Durable Object restarted while its container kept running: restore the timeout and monitoring.
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(this.sleepMs()));
      this.observeExit();
    }
  }

  sleepMs() {
    const minutes = Number(this.env.SLEEP_AFTER_MINUTES) || DEFAULT_SLEEP_MINUTES;
    return minutes * 60 * 1000;
  }

  async fetch(request) {
    try {
      this.starting ??= this.startAndWaitForPort().finally(() => { this.starting = undefined; });
      await this.starting;
    } catch (error) {
      console.error("Backend container is not ready:", error);
      // The page retries on this exact answer (frontend/js/api.js).
      return json(503, { detail: "The server is starting." }, { "X-Container": "starting", "Retry-After": "4" });
    }
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container.getTcpPort(PORT).fetch(forwarded);
  }

  async startAndWaitForPort() {
    const container = this.ctx.container;
    if (!container.running) {
      const env = {
        PIANO_MAX_UPLOAD_MB: "90", // Cloudflare rejects request bodies over 100 MB
        PIANO_MAX_ACTIVE_JOBS: "2", // each song uses the whole machine; this also caps your bill
        PIANO_KEEP_AUDIO: "0", // the container disk is small and is wiped when it sleeps
      };
      // Optional secrets, only passed on when they are set (see README: YouTube from the cloud).
      for (const name of ["YT_PROXY", "YT_COOKIES"]) if (this.env[name]) env[name] = this.env[name];
      container.start({
        image: container.images.base,
        instance: INSTANCE,
        enableInternet: true, // YouTube
        env,
      });
    }
    this.observeExit();
    await container.setInactivityTimeout(this.sleepMs());

    // `running` only means startup was requested: wait until the web server answers.
    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < READY_ATTEMPTS; attempt++) {
      try {
        const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // not listening yet
      }
      await scheduler.wait(1000);
    }
    throw new Error("The backend did not answer on /health in time");
  }

  observeExit() {
    if (this.monitoring) return;
    this.monitoring = this.ctx.container.monitor()
      .then(() => console.log("Backend container exited"))
      .catch((error) => console.error("Backend container failed:", error))
      .finally(() => { this.monitoring = undefined; });
    this.ctx.waitUntil(this.monitoring);
  }
}

export default {
  fetch: (request, env) => handle(request, env),
};
