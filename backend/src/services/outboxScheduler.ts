import type { Prisma } from "@prisma/client";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { recoverStaleOutboxSends, sendOutboxEmail } from "./mailboxSender";
import { runSlaMonitor } from "./mailboxRouting";
import { runMailboxHealthChecks } from "./mailboxHealth";
import { pruneRealtimeEvents, runMailboxRetention } from "./mailboxRetention";
import { pruneAuditLogs } from "./auditRetention";
import { acquireLease, releaseLease, renewLease } from "../lib/lease";

type Deliver = Parameters<typeof sendOutboxEmail>[1];

const MAX_BATCH = 25;
// Replies and manual mail must not sit behind a large sequence campaign.
const TRANSACTIONAL_KINDS = ["manual", "reply"];

let running = false;

/** Takes one row from each queue per pass so one mailbox cannot fill the batch. */
function interleave(queues: string[][], limit: number): string[] {
  const selected: string[] = [];
  const longest = Math.max(0, ...queues.map((queue) => queue.length));
  for (let index = 0; index < longest && selected.length < limit; index += 1) {
    for (const queue of queues) {
      const id = queue[index];
      if (id) selected.push(id);
      if (selected.length >= limit) break;
    }
  }
  return selected;
}

/**
 * Recovers interrupted sends in every workspace, then retries due automatic
 * sends. Approval-mode messages stay queued until someone sends them.
 */
export async function runOutboxQueue(
  now = new Date(),
  deliver?: Deliver,
  onProgress?: () => Promise<void>,
) {
  const workspaces = await prismaUnscoped.workspace.findMany({
    select: { id: true, mailboxSendMode: true },
  });
  let recovered = 0;
  let attempted = 0;
  for (const workspace of workspaces) {
    await onProgress?.();
    await runWithWorkspace(workspace.id, async () => {
      const stale = await recoverStaleOutboxSends(now);
      recovered += stale.count;
      // Approval mode still honors a schedule the user explicitly set; only
      // unscheduled rows wait for a human to press Send.
      const scheduledOnly = workspace.mailboxSendMode !== "automatic";

      const dueWhere: Prisma.EmailOutboxWhereInput = {
        AND: [
          {
            OR: [
              { status: "queued" },
              { status: "failed", failureType: "retryable", nextAttemptAt: { lte: now } },
            ],
          },
          scheduledOnly
            ? { scheduledAt: { not: null, lte: now } }
            : { OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }] },
        ],
        blockedReason: null,
      };
      // Allocate the batch across mailboxes instead of letting the oldest rows
      // from a single mailbox consume every slot.
      const lanes = await prisma.emailOutbox.groupBy({
        by: ["mailboxId"],
        where: dueWhere,
        _min: { createdAt: true },
      });
      lanes.sort(
        (left, right) =>
          (left._min.createdAt?.getTime() ?? 0) - (right._min.createdAt?.getTime() ?? 0) ||
          String(left.mailboxId).localeCompare(String(right.mailboxId)),
      );
      if (lanes.length) {
        const budget = lanes.length <= MAX_BATCH ? MAX_BATCH : 1;
        const fetchLane = async (
          mailboxId: string | null,
          kinds: Prisma.EmailOutboxWhereInput["kind"],
        ) =>
          (
            await prisma.emailOutbox.findMany({
              where: { ...dueWhere, mailboxId, kind: kinds },
              select: { id: true },
              orderBy: { createdAt: "asc" },
              take: budget,
            })
          ).map((row) => row.id);

        const transactional = await Promise.all(
          lanes.map((lane) => fetchLane(lane.mailboxId, { in: TRANSACTIONAL_KINDS })),
        );
        const selected = interleave(transactional, MAX_BATCH);
        if (selected.length < MAX_BATCH) {
          const marketing = await Promise.all(
            lanes.map((lane) => fetchLane(lane.mailboxId, { notIn: TRANSACTIONAL_KINDS })),
          );
          selected.push(...interleave(marketing, MAX_BATCH - selected.length));
        }
        for (const id of selected) {
          attempted += 1;
          try {
            if (deliver) await sendOutboxEmail(id, deliver);
            else await sendOutboxEmail(id);
          } catch (error) {
            console.error("[outbox-scheduler]", id, error instanceof Error ? error.message : error);
          }
          // SMTP timeouts can make one batch outlast a short lease.
          await onProgress?.();
        }
      }
    });
  }
  return { recovered, attempted };
}

let ticks = 0;

/** Processes the durable outbox queue and periodic inbox operations. */
export function startOutboxScheduler() {
  if (process.env.OUTBOX_SCHEDULER === "off") return () => undefined;
  const tick = async () => {
    if (running) return;
    running = true;
    const lease = "outbox-scheduler";
    const renew = async () => {
      await renewLease(lease, 180_000);
    };
    try {
      if (!(await acquireLease(lease, 180_000))) return;
      await runOutboxQueue(new Date(), undefined, renew);
      ticks += 1;
      if (ticks % 5 === 0) {
        await renew();
        await runSlaMonitor().catch((error) =>
          console.error("[sla-monitor]", error instanceof Error ? error.message : error),
        );
        await renew();
        await runMailboxHealthChecks().catch((error) =>
          console.error("[mailbox-health]", error instanceof Error ? error.message : error),
        );
        await pruneRealtimeEvents().catch(() => undefined);
      }
      if (ticks % 360 === 0) {
        await renew();
        await runMailboxRetention().catch((error) =>
          console.error("[mailbox-retention]", error instanceof Error ? error.message : error),
        );
        await pruneAuditLogs().catch((error) =>
          console.error("[audit-retention]", error instanceof Error ? error.message : error),
        );
      }
    } catch (error) {
      console.error("[outbox-scheduler]", error instanceof Error ? error.message : error);
    } finally {
      await releaseLease(lease);
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
