import type { Prisma } from "@prisma/client";
import { prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { logger } from "../lib/logger";
import type { ModuleId } from "../lib/modules";
import { getWorkspaceEntitlements } from "./entitlements";
import { recordUsage } from "./usage";

const STALE_RUNNING_MS = 5 * 60_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 6 * 60 * 60_000;

export type JobHandlerContext = {
  jobId: string;
  attempt: number;
  maxAttempts: number;
};

export type JobHandler = (
  payload: Record<string, unknown>,
  context: JobHandlerContext,
) => Promise<void>;

const handlers = new Map<string, JobHandler>();
const handlerModules = new Map<string, ModuleId>();

/**
 * Handlers are registered by first-party modules; a job cannot load code from
 * the database. A handler may require a plan module, in which case its jobs
 * stay pending while the module is not entitled (for example after a downgrade)
 * and resume if the workspace upgrades again.
 */
export function registerJobHandler(
  type: string,
  handler: JobHandler,
  options: { module?: ModuleId } = {},
): void {
  handlers.set(type, handler);
  if (options.module) handlerModules.set(type, options.module);
  else handlerModules.delete(type);
}

/** Exponential backoff with a little jitter so retries do not stampede. */
export function retryDelayMs(attempt: number, base = RETRY_BASE_MS): number {
  const exponential = base * 2 ** Math.max(0, attempt - 1);
  const jitter = Math.floor(Math.random() * Math.min(base, 5_000));
  return Math.min(exponential + jitter, RETRY_MAX_MS);
}

function parseJobPayload(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function truncate(value: string, max = 500): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export type EnqueueJobInput = {
  workspaceId: string;
  type: string;
  payload?: Record<string, unknown>;
  runAt?: Date;
  maxAttempts?: number;
  /** A duplicate key returns the existing job instead of creating a second one. */
  idempotencyKey?: string;
};

/**
 * Writes a durable job row. Enqueuing is the only way work is scheduled, so a
 * process restart never loses queued work and a retry never creates a second
 * copy when it carries an idempotency key.
 */
export async function enqueueJob(input: EnqueueJobInput, client?: Prisma.TransactionClient) {
  const db = client ?? prismaUnscoped;
  const type = input.type.trim();
  if (!type) throw new Error("A job type is required.");
  if (!input.workspaceId) throw new Error("A workspace is required to enqueue a job.");
  const data = {
    workspaceId: input.workspaceId,
    type,
    payload: JSON.stringify(input.payload ?? {}),
    runAt: input.runAt ?? new Date(),
    maxAttempts: Math.max(1, Math.min(input.maxAttempts ?? 5, 25)),
  };
  if (!input.idempotencyKey) {
    return db.job.create({ data });
  }
  return db.job.upsert({
    where: {
      workspaceId_type_idempotencyKey: {
        workspaceId: input.workspaceId,
        type,
        idempotencyKey: input.idempotencyKey,
      },
    },
    create: { ...data, idempotencyKey: input.idempotencyKey },
    update: {},
  });
}

/**
 * Returns jobs left running by a process that died to the queue. The attempt
 * counter is not reset: a crash still counts against the retry budget so a
 * poison job cannot loop forever.
 */
export async function recoverStaleJobs(now = new Date(), workspaceId?: string): Promise<number> {
  const result = await prismaUnscoped.job.updateMany({
    where: {
      ...(workspaceId ? { workspaceId } : {}),
      status: "running",
      lockedAt: { lt: new Date(now.getTime() - STALE_RUNNING_MS) },
    },
    data: { status: "pending", lockedAt: null, lockedBy: null, runAt: now },
  });
  return result.count;
}

async function finishJob(jobId: string) {
  await prismaUnscoped.job.update({
    where: { id: jobId },
    data: { status: "succeeded", lastError: null, finishedAt: new Date(), lockedAt: null, lockedBy: null },
  });
}

async function failJob(
  job: { id: string; workspaceId: string; type: string; attempts: number; maxAttempts: number },
  message: string,
) {
  const exhausted = job.attempts >= job.maxAttempts;
  await prismaUnscoped.job.update({
    where: { id: job.id },
    data: exhausted
      ? {
          status: "dead",
          lastError: truncate(message, 1_000),
          finishedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
        }
      : {
          status: "pending",
          lastError: truncate(message, 1_000),
          runAt: new Date(Date.now() + retryDelayMs(job.attempts)),
          lockedAt: null,
          lockedBy: null,
        },
  });
  return exhausted;
}

async function executeJob(job: {
  id: string;
  workspaceId: string;
  type: string;
  payload: string;
  attempts: number;
  maxAttempts: number;
}) {
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`No handler is registered for job type ${job.type}.`);
    await handler(parseJobPayload(job.payload), {
      jobId: job.id,
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
    });
    await finishJob(job.id);
    // Metering is best effort: a counter failure must not re-run delivered work.
    await recordUsage(job.workspaceId, "automation.runs").catch((error) =>
      logger.warn("automation.usage_failed", {
        workspaceId: job.workspaceId,
        error: errorMessage(error),
      }),
    );
    return "succeeded" as const;
  } catch (error) {
    const message = errorMessage(error);
    const dead = await failJob(job, message);
    logger.warn("automation.job_failed", {
      jobId: job.id,
      type: job.type,
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
      dead,
      error: message,
    });
    return dead ? ("dead" as const) : ("retried" as const);
  }
}

export type RunJobQueueResult = {
  processed: number;
  succeeded: number;
  retried: number;
  dead: number;
};

/**
 * Claims and runs due jobs one at a time. The conditional UPDATE is the claim:
 * only the worker whose WHERE still matches pending can move the row to
 * running, so replicas and overlapping ticks cannot double-run an attempt.
 */
export async function runJobQueue(
  now = new Date(),
  options: { limitPerWorkspace?: number; workspaceId?: string } = {},
): Promise<RunJobQueueResult> {
  const limit = Math.max(1, Math.min(options.limitPerWorkspace ?? 10, 50));
  const workspaces = options.workspaceId
    ? [{ id: options.workspaceId }]
    : await prismaUnscoped.workspace.findMany({ select: { id: true } });
  const result: RunJobQueueResult = { processed: 0, succeeded: 0, retried: 0, dead: 0 };
  await recoverStaleJobs(now, options.workspaceId);

  for (const workspace of workspaces) {
    await runWithWorkspace(workspace.id, async () => {
      const due = await prismaUnscoped.job.findMany({
        where: { workspaceId: workspace.id, status: "pending", runAt: { lte: now } },
        orderBy: [{ runAt: "asc" }, { createdAt: "asc" }],
        take: limit,
        select: { id: true, type: true },
      });
      const gatedModules = [
        ...new Set(
          due
            .map((row) => handlerModules.get(row.type))
            .filter((moduleId): moduleId is ModuleId => Boolean(moduleId)),
        ),
      ];
      const entitled = gatedModules.length
        ? new Set((await getWorkspaceEntitlements(workspace.id)).entitlements)
        : null;
      for (const row of due) {
        const requiredModule = handlerModules.get(row.type);
        // Leave the job untouched so an upgrade resumes it without spending an
        // attempt or dead-lettering work the customer already paid for.
        if (requiredModule && entitled && !entitled.has(requiredModule)) continue;
        const claimed = await prismaUnscoped.job.updateMany({
          where: { id: row.id, workspaceId: workspace.id, status: "pending" },
          data: {
            status: "running",
            lockedAt: now,
            lockedBy: `${process.pid}:${workspace.id}`,
            attempts: { increment: 1 },
          },
        });
        if (claimed.count !== 1) continue;
        const job = await prismaUnscoped.job.findUnique({ where: { id: row.id } });
        if (!job) continue;
        result.processed += 1;
        const outcome = await executeJob(job);
        if (outcome === "succeeded") result.succeeded += 1;
        else if (outcome === "retried") result.retried += 1;
        else result.dead += 1;
      }
    });
  }
  return result;
}

/** Requeues a dead or failed job with a fresh attempt budget. */
export type DeadFanoutJob = {
  id: string;
  eventId: string | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  finishedAt: Date | null;
};

/** Dead fan-out jobs leave their event unpublished; surface them for operator retry. */
export async function listDeadFanoutJobs(workspaceId: string, take = 10): Promise<DeadFanoutJob[]> {
  const rows = await prismaUnscoped.job.findMany({
    where: { workspaceId, type: "webhook.fanout", status: "dead" },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    take,
    select: {
      id: true,
      payload: true,
      attempts: true,
      maxAttempts: true,
      lastError: true,
      finishedAt: true,
    },
  });
  return rows.map((row) => {
    const payload = parseJobPayload(row.payload);
    return {
      id: row.id,
      eventId: typeof payload.eventId === "string" ? payload.eventId : null,
      attempts: row.attempts,
      maxAttempts: row.maxAttempts,
      lastError: row.lastError,
      finishedAt: row.finishedAt,
    };
  });
}

export async function retryJob(workspaceId: string, jobId: string) {
  const job = await prismaUnscoped.job.findFirst({ where: { id: jobId, workspaceId } });
  if (!job) return null;
  if (job.status !== "dead") throw new HttpError(400, "Only a dead job can be retried.");
  return prismaUnscoped.job.update({
    where: { id: job.id },
    data: {
      status: "pending",
      attempts: 0,
      runAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      lastError: null,
      finishedAt: null,
    },
  });
}
