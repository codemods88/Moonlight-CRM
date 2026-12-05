import type { Context, Next } from "hono";

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

function clientKey(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for");
  const ip =
    forwarded
      ?.split(",")[0]
      ?.trim() ||
    c.req.header("x-real-ip") ||
    c.req.header("cf-connecting-ip") ||
    "";
  // Hosts without a proxy header share one bucket. That is intentionally
  // conservative: it can only slow abusive bursts, never allow more.
  return ip || "unknown";
}

/**
 * Consumes one token from a fixed window. In-process state is per replica, so
 * a multi-replica deployment still needs an edge/proxy limit; this protects a
 * single instance from password-reset, invite and key-creation floods.
 */
export function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): { ok: boolean; retryAfter: number } {
  if (buckets.size > MAX_BUCKETS) {
    for (const [bucketKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(bucketKey);
    }
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfter: 0 };
  }
  if (bucket.count >= limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  bucket.count += 1;
  return { ok: true, retryAfter: 0 };
}

export function rateLimit(name: string, limit: number, windowMs: number) {
  return async (c: Context, next: Next) => {
    const result = consumeRateLimit(`${name}:${clientKey(c)}`, limit, windowMs);
    if (!result.ok) {
      c.header("Retry-After", String(result.retryAfter));
      c.header("Cache-Control", "no-store");
      return c.json({ error: "Too many requests. Please try again shortly." }, 429);
    }
    return next();
  };
}

/** Test helper: clears in-process buckets. */
export function resetRateLimits(): void {
  buckets.clear();
}
