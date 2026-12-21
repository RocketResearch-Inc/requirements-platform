/**
 * Pure runtime helpers for read-only hosted preview headers (`X-Robots-Tag`)
 * and bounded health-probe DB caching.
 *
 * Note: `X-Robots-Tag: noindex, nofollow, noarchive` and `robots.txt` are
 * crawler politeness signals ONLY — they are NOT access control.
 */

export function isReadOnlyPreviewEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.ALLOW_READ_ONLY_PREVIEW?.trim().toLowerCase() ?? "";
  return raw === "true" || raw === "1" || raw === "yes";
}

export function buildPreviewRobotsHeaders(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  if (!isReadOnlyPreviewEnv(env)) return {};
  return {
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  };
}

export interface HealthProbeCache {
  check: () => Promise<"ok" | "error">;
  reset: () => void;
}

/**
 * Caches a lightweight DB liveness probe for a short TTL (default 3s) so bursts
 * of unauthenticated `/api/health` requests cannot hammer a small preview DB
 * while still surfacing real DB outages quickly and never rate-limiting Render's
 * own health checker.
 */
export function createCachedHealthProbe(
  probeFn: () => Promise<void>,
  ttlMs = 3000,
  clock: () => number = Date.now,
  deadlineMs = 2000,
): HealthProbeCache {
  let cachedStatus: "ok" | "error" | null = null;
  let expiresAt = 0;
  let inFlight: Promise<"ok" | "error"> | null = null;

  return {
    async check() {
      if (cachedStatus !== null && clock() < expiresAt) {
        return cachedStatus;
      }
      if (inFlight) {
        return inFlight;
      }
      // A slow database must still get a full quiet interval after completion.
      // Ignore a late completion if reset() has invalidated this probe.
      const query = Promise.resolve().then(probeFn).then(
        () => "ok" as const,
        () => "error" as const,
      );
      // Bound the HTTP wait. Do not launch more queries while the first
      // still occupies a connection. Database timeouts remain necessary.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<"error">((resolve) => {
        timer = setTimeout(() => resolve("error"), deadlineMs);
      });
      const pending = Promise.race([query, deadline]);
      inFlight = pending;
      const result = await pending;
      clearTimeout(timer);
      void query.then(() => {
        if (inFlight === pending) {
          cachedStatus = result;
          expiresAt = clock() + ttlMs;
          inFlight = null;
        }
      });
      return result;
    },
    reset() {
      cachedStatus = null;
      expiresAt = 0;
      inFlight = null;
    },
  };
}
