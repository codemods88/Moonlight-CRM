import type { Context, Next } from "hono";
import { getConnInfo } from "hono/bun";
import { prismaUnscoped } from "./prisma";

/**
 * Uses the actual Bun socket address. Forwarded headers are only trusted when
 * TRUST_PROXY=true, because a direct client can spoof them to rotate buckets.
 * Without a usable socket address every caller shares one conservative bucket.
 */
export function rateLimitClientKey(c: Context): string {
  try {
    const address = getConnInfo(c).remote.address;
    if (address) return address;
  } catch {
    // Tests and non-Bun adapters may not expose connection info.
  }
  if ((process.env.TRUST_PROXY ?? "").trim().toLowerCase() === "true") {
    const forwarded = c.req.header("x-forwarded-for");
    return (
      forwarded?.split(",")[0]?.trim() ||
      c.req.header("x-real-ip") ||
      c.req.header("cf-connecting-ip") ||
      "unknown"
    );
  }
  return "unknown";
}

/**
 * Consumes one token from a fixed window. The bucket lives in the database so
 * limits hold across API replicas. The increment is atomic; a reset is a
 * compare-and-set, so a window cannot be reopened by a stale worker.
 */
export async function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<{ ok: boolean; retryAfter: number }> {
  const date = new Date(now);
  const resetAt = new Date(now + windowMs);
  await prismaUnscoped.rateLimitBucket.updateMany({
    where: { key, resetAt: { lte: date } },
    data: { count: 1, resetAt },
  });

  let bucket;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      bucket = await prismaUnscoped.rateLimitBucket.upsert({
        where: { key },
        create: { key, count: 1, resetAt },
        update: { count: { increment: 1 } },
      });
      break;
    } catch {
      // A concurrent create can win the unique key. Retry the atomic upsert.
      if (attempt === 2) throw new Error("Could not update the rate-limit bucket.");
    }
  }
  if (!bucket) throw new Error("Could not update the rate-limit bucket.");

  // Opportunistic cleanup; deleting a handful of expired buckets keeps the
  // table bounded without a dedicated scheduler.
  if (Math.random() < 0.01) {
    await prismaUnscoped.rateLimitBucket
      .deleteMany({ where: { resetAt: { lt: new Date(now - 60 * 60_000) } } })
      .catch(() => undefined);
  }

  if (bucket.count > limit) {
    return {
      ok: false,
      retryAfter: Math.max(1, Math.ceil((bucket.resetAt.getTime() - now) / 1000)),
    };
  }
  return { ok: true, retryAfter: 0 };
}

export function rateLimit(name: string, limit: number, windowMs: number) {
  return async (c: Context, next: Next) => {
    const result = await consumeRateLimit(`${name}:${rateLimitClientKey(c)}`, limit, windowMs);
    if (!result.ok) {
      c.header("Retry-After", String(result.retryAfter));
      c.header("Cache-Control", "no-store");
      const requestId = (c as unknown as { get: (key: string) => unknown }).get("requestId");
      c.header("X-Error-Code", "RATE_LIMITED");
      return c.json(
        {
          error: "Too many requests. Please try again shortly.",
          code: "RATE_LIMITED",
          requestId: typeof requestId === "string" ? requestId : null,
        },
        429,
      );
    }
    return next();
  };
}

/** Test helper: clears shared buckets. */
export async function resetRateLimits(): Promise<void> {
  await prismaUnscoped.rateLimitBucket.deleteMany({});
}
