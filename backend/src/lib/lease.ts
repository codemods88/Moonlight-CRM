import crypto from "node:crypto";
import { prismaUnscoped } from "./prisma";

/**
 * A database-backed lease keeps scheduled work single-owner across replicas.
 * SQLite has one writer anyway; PostgreSQL makes the conditional update atomic.
 */
const ownerId = crypto.randomUUID();

export async function acquireLease(name: string, ttlMs = 5 * 60_000): Promise<boolean> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  try {
    await prismaUnscoped.jobLease.create({ data: { name, ownerId, expiresAt } });
    return true;
  } catch {
    const claimed = await prismaUnscoped.jobLease.updateMany({
      where: { name, expiresAt: { lt: now } },
      data: { ownerId, expiresAt },
    });
    if (claimed.count) return true;
    const existing = await prismaUnscoped.jobLease.findUnique({
      where: { name },
      select: { ownerId: true, expiresAt: true },
    });
    return existing?.ownerId === ownerId && Boolean(existing.expiresAt && existing.expiresAt > now);
  }
}

/** Extends a lease this process still owns, so long jobs stay single-owner. */
export async function renewLease(name: string, ttlMs = 5 * 60_000): Promise<boolean> {
  const updated = await prismaUnscoped.jobLease
    .updateMany({
      where: { name, ownerId },
      data: { expiresAt: new Date(Date.now() + ttlMs) },
    })
    .catch(() => null);
  return Boolean(updated?.count);
}

export async function releaseLease(name: string): Promise<void> {
  await prismaUnscoped.jobLease
    .deleteMany({ where: { name, ownerId } })
    .catch(() => undefined);
}

export function leaseOwner(): string {
  return ownerId;
}
