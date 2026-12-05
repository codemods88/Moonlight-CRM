import { createHash } from "node:crypto";
import { prismaUnscoped } from "../lib/prisma";

/** Chain id used for audit entries that have no workspace. */
export const GLOBAL_AUDIT_CHAIN = "__global__";

const MAX_APPEND_ATTEMPTS = 8;

/**
 * SQLite has one writer, so concurrent interactive transactions on the same
 * chain time out rather than queue. Serialise appends per chain in this
 * process; the optimistic compare-and-swap below still protects against other
 * processes and replicas.
 */
const localChainQueues = new Map<string, Promise<unknown>>();

async function withChainLock<T>(chainId: string, task: () => Promise<T>): Promise<T> {
  const previous = localChainQueues.get(chainId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  localChainQueues.set(chainId, next);
  try {
    return await next;
  } finally {
    if (localChainQueues.get(chainId) === next) localChainQueues.delete(chainId);
  }
}

export type AuditEntryInput = {
  workspaceId: string | null;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  metadata: string | null;
};

type HashedFields = {
  workspaceId: string | null;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  metadata: string | null;
  createdAt: Date;
  sequence: number;
  prevHash: string | null;
};

class AuditChainConflict extends Error {}

/** Canonical hash over the fields that make up an audit entry. */
export function hashAuditEntry(entry: HashedFields): string {
  const payload = JSON.stringify([
    entry.workspaceId,
    entry.sequence,
    entry.prevHash,
    entry.actorId,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.summary,
    entry.metadata,
    entry.createdAt.toISOString(),
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

function isRetryable(error: unknown): boolean {
  if (error instanceof AuditChainConflict) return true;
  const code = typeof error === "object" && error !== null ? (error as { code?: string }).code : undefined;
  // P2002 unique race while creating the chain head, P2034 write conflict.
  return code === "P2002" || code === "P2034";
}

/**
 * Appends one entry to the workspace's chain.
 *
 * The chain head is updated with an optimistic compare-and-swap. If another
 * writer wins the race the transaction rolls back (including the audit row) and
 * the append is retried, so sequence numbers and hashes never fork.
 */
export async function appendAuditEntry(input: AuditEntryInput) {
  const chainId = input.workspaceId ?? GLOBAL_AUDIT_CHAIN;
  return withChainLock(chainId, async () => {
    for (let attempt = 0; attempt < MAX_APPEND_ATTEMPTS; attempt += 1) {
    try {
      return await prismaUnscoped.$transaction(async (tx) => {
        const head = await tx.auditChain.upsert({
          where: { workspaceId: chainId },
          create: { workspaceId: chainId },
          update: {},
        });

        const sequence = head.lastSequence + 1;
        const prevHash = head.lastHash;
        const createdAt = new Date();
        const hash = hashAuditEntry({
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
          summary: input.summary,
          metadata: input.metadata,
          createdAt,
          sequence,
          prevHash,
        });

        const advanced = await tx.auditChain.updateMany({
          where: { workspaceId: chainId, lastSequence: head.lastSequence },
          data: { lastSequence: sequence, lastHash: hash },
        });
        if (advanced.count !== 1) throw new AuditChainConflict();

        return tx.auditLog.create({
          data: {
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            action: input.action,
            entityType: input.entityType,
            entityId: input.entityId,
            summary: input.summary,
            metadata: input.metadata,
            createdAt,
            sequence,
            prevHash,
            hash,
          },
        });
      });
      } catch (error) {
        if (!isRetryable(error) || attempt === MAX_APPEND_ATTEMPTS - 1) throw error;
        await new Promise((resolve) => setTimeout(resolve, 5 + attempt * 10));
      }
    }
    throw new Error("Could not append the audit entry.");
  });
}

export type AuditChainVerification = {
  ok: boolean;
  checked: number;
  legacy: number;
  reason: string | null;
  brokenAt: { id: string; sequence: number | null } | null;
};

/**
 * Recomputes the chain for a workspace (or the global chain when null).
 * Entries created before the chain existed have no hash and are counted as
 * legacy rather than reported as tampering.
 */
export async function verifyAuditChain(workspaceId: string | null): Promise<AuditChainVerification> {
  const chainId = workspaceId ?? GLOBAL_AUDIT_CHAIN;
  const where = { workspaceId };
  const [rows, head, legacy] = await Promise.all([
    prismaUnscoped.auditLog.findMany({
      where: { ...where, hash: { not: null } },
      orderBy: [{ sequence: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        workspaceId: true,
        actorId: true,
        action: true,
        entityType: true,
        entityId: true,
        summary: true,
        metadata: true,
        createdAt: true,
        sequence: true,
        prevHash: true,
        hash: true,
      },
    }),
    prismaUnscoped.auditChain.findUnique({ where: { workspaceId: chainId } }),
    prismaUnscoped.auditLog.count({ where: { ...where, hash: null } }),
  ]);

  const broken = (reason: string, row?: { id: string; sequence: number | null }): AuditChainVerification => ({
    ok: false,
    checked: rows.length,
    legacy,
    reason,
    brokenAt: row ? { id: row.id, sequence: row.sequence } : null,
  });

  let previousHash: string | null = null;
  let expectedSequence = 1;
  for (const row of rows) {
    if (row.sequence !== expectedSequence) {
      return broken(`Sequence ${expectedSequence} is missing.`, row);
    }
    if (row.prevHash !== previousHash) {
      return broken("The entry does not link to the previous hash.", row);
    }
    const recomputed = hashAuditEntry({
      workspaceId: row.workspaceId,
      actorId: row.actorId,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      summary: row.summary,
      metadata: row.metadata,
      createdAt: row.createdAt,
      sequence: row.sequence,
      prevHash: row.prevHash,
    });
    if (!row.hash || recomputed !== row.hash) {
      return broken("The entry contents do not match their hash.", row);
    }
    previousHash = row.hash;
    expectedSequence += 1;
  }

  if (!head) {
    if (rows.length === 0) return { ok: true, checked: 0, legacy, reason: null, brokenAt: null };
    return broken("The chain head is missing.");
  }
  if (rows.length === 0) {
    return head.lastSequence === 0 && head.lastHash === null
      ? { ok: true, checked: 0, legacy, reason: null, brokenAt: null }
      : broken("The chain head exists but has no entries.");
  }
  if (head.lastSequence !== rows.length) {
    return broken("The chain head does not match the number of entries.");
  }
  if (head.lastHash !== previousHash) {
    return broken("The chain head does not match the last entry hash.");
  }

  return { ok: true, checked: rows.length, legacy, reason: null, brokenAt: null };
}
