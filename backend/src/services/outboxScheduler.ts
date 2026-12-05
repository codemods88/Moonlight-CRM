import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { recoverStaleOutboxSends, sendOutboxEmail } from "./mailboxSender";
import { runSlaMonitor } from "./mailboxRouting";
import { runMailboxHealthChecks } from "./mailboxHealth";
import { pruneRealtimeEvents, runMailboxRetention } from "./mailboxRetention";
import { acquireLease, releaseLease, renewLease } from "../lib/lease";

type Deliver = Parameters<typeof sendOutboxEmail>[1];

let running = false;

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
      if (workspace.mailboxSendMode !== "automatic") return;

      const due = await prisma.emailOutbox.findMany({
        where: {
          OR: [
            { status: "queued" },
            { status: "failed", failureType: "retryable", nextAttemptAt: { lte: now } },
          ],
          blockedReason: null,
        },
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: 25,
      });
      for (const email of due) {
        attempted += 1;
        try {
          if (deliver) await sendOutboxEmail(email.id, deliver);
          else await sendOutboxEmail(email.id);
        } catch (error) {
          console.error("[outbox-scheduler]", email.id, error instanceof Error ? error.message : error);
        }
        // SMTP timeouts can make one batch outlast a short lease.
        await onProgress?.();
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
