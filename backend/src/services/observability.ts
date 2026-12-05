import { prismaUnscoped } from "../lib/prisma";

const SYNC_STALE_MS = 2 * 60 * 60_000;
const REALTIME_BACKLOG_WINDOW_MS = 5 * 60_000;
const OUTBOX_STATUSES = ["queued", "sending", "sent", "failed", "blocked", "draft", "discarded"] as const;

function metric(name: string, help: string, type: "gauge" | "counter", samples: string[]): string {
  return [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples].join("\n");
}

/**
 * Operational metrics are intentionally global: they are consumed by the
 * deployment's monitoring, not by a workspace. They must not contain customer
 * data such as addresses, subjects or mailbox names.
 */
export async function collectMetrics(now = new Date(), workspaceId?: string): Promise<string> {
  // Bearer-token scrapes are deployment-wide; a signed-in Super Admin sees
  // only their own workspace so metrics cannot leak another tenant's volume.
  const scope = workspaceId ? { workspaceId } : {};
  const [
    outboxCounts,
    oldestQueued,
    syncMailboxes,
    slaTotal,
    slaActive,
    realtimeBacklog,
    backupPolicy,
    backupCounts,
    bootstrap,
    workspaceCount,
  ] = await Promise.all([
      prismaUnscoped.emailOutbox.groupBy({
        by: ["status"],
        where: scope,
        _count: { _all: true },
      }),
      prismaUnscoped.emailOutbox.findFirst({
        where: { ...scope, status: "queued" },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
      prismaUnscoped.mailbox.findMany({
        where: { ...scope, enabled: true, syncEnabled: true },
        select: { lastSyncAt: true },
      }),
      prismaUnscoped.conversation.count({
        where: { ...scope, slaBreachedAt: { not: null } },
      }),
      prismaUnscoped.conversation.count({
        where: {
          ...scope,
          status: "open",
          mailboxId: { not: null },
          slaDueAt: { lt: now },
          slaNotifiedAt: null,
        },
      }),
      prismaUnscoped.realtimeEvent.count({
        where: {
          ...scope,
          createdAt: { gte: new Date(now.getTime() - REALTIME_BACKLOG_WINDOW_MS) },
        },
      }),
      prismaUnscoped.backupPolicy.findUnique({ where: { id: "instance" } }),
      prismaUnscoped.backupRun.groupBy({ by: ["status"], _count: { _all: true } }),
      prismaUnscoped.instanceBootstrap.findUnique({ where: { id: "instance" } }),
      prismaUnscoped.workspace.count(),
    ]);

  const counts = new Map(outboxCounts.map((row) => [row.status, row._count._all]));
  const staleSync = syncMailboxes.filter(
    (mailbox) =>
      !mailbox.lastSyncAt || now.getTime() - mailbox.lastSyncAt.getTime() > SYNC_STALE_MS,
  ).length;
  const oldestQueuedAge = oldestQueued
    ? Math.max(0, Math.floor((now.getTime() - oldestQueued.createdAt.getTime()) / 1000))
    : 0;
  const backupCountsByStatus = new Map(backupCounts.map((row) => [row.status, row._count._all]));
  const backupAge = backupPolicy?.lastSuccessAt
    ? Math.max(0, Math.floor((now.getTime() - backupPolicy.lastSuccessAt.getTime()) / 1000))
    : -1;

  const lines = [
    metric(
      "moonlight_outbox_emails",
      "Emails currently in the outbox by status.",
      "gauge",
      OUTBOX_STATUSES.map(
        (status) => `moonlight_outbox_emails{status="${status}"} ${counts.get(status) ?? 0}`,
      ),
    ),
    metric(
      "moonlight_outbox_oldest_queued_age_seconds",
      "Age in seconds of the oldest queued email; 0 when the queue is empty.",
      "gauge",
      [`moonlight_outbox_oldest_queued_age_seconds ${oldestQueuedAge}`],
    ),
    metric(
      "moonlight_mailbox_sync_enabled",
      "Mailboxes with inbound sync enabled.",
      "gauge",
      [`moonlight_mailbox_sync_enabled ${syncMailboxes.length}`],
    ),
    metric(
      "moonlight_mailbox_sync_stale",
      "Enabled mailboxes whose last successful sync is missing or older than two hours.",
      "gauge",
      [`moonlight_mailbox_sync_stale ${staleSync}`],
    ),
    metric(
      "moonlight_sla_breaches_total",
      "Conversations currently marked with an SLA breach.",
      "gauge",
      [`moonlight_sla_breaches_total ${slaTotal}`],
    ),
    metric(
      "moonlight_sla_breaches_active",
      "Open mailbox conversations past their SLA target and not yet notified.",
      "gauge",
      [`moonlight_sla_breaches_active ${slaActive}`],
    ),
    metric(
      "moonlight_realtime_backlog_events",
      "Fan-out events written in the last five minutes; sustained growth indicates a delivery backlog.",
      "gauge",
      [`moonlight_realtime_backlog_events ${realtimeBacklog}`],
    ),
    metric(
      "moonlight_backup_schedule_enabled",
      "Whether instance backup scheduling is enabled (1) or disabled (0).",
      "gauge",
      [`moonlight_backup_schedule_enabled ${backupPolicy?.enabled ? 1 : 0}`],
    ),
    metric(
      "moonlight_backup_last_success_age_seconds",
      "Age in seconds of the last successful instance backup; -1 when no backup has succeeded.",
      "gauge",
      [`moonlight_backup_last_success_age_seconds ${backupAge}`],
    ),
    metric(
      "moonlight_backup_runs_total",
      "Instance backup runs by current status.",
      "gauge",
      ["succeeded", "failed", "running", "pruned", "deleted"].map(
        (status) => `moonlight_backup_runs_total{status="${status}"} ${backupCountsByStatus.get(status) ?? 0}`,
      ),
    ),
    ...(workspaceId
      ? []
      : [
          metric(
            "moonlight_workspaces_total",
            "Total workspaces on the instance.",
            "gauge",
            [`moonlight_workspaces_total ${workspaceCount}`],
          ),
          metric(
            "moonlight_bootstrap_state",
            "Singleton first-workspace bootstrap state (idle when no row exists).",
            "gauge",
            ["idle", "claiming", "completed", "failed"].map(
              (status) =>
                `moonlight_bootstrap_state{status="${status}"} ${
                  (bootstrap?.status ?? "idle") === status ? 1 : 0
                }`,
            ),
          ),
          metric(
            "moonlight_bootstrap_claim_expires_in_seconds",
            "Seconds until the active bootstrap claim expires; -1 when no claim is active.",
            "gauge",
            [
              `moonlight_bootstrap_claim_expires_in_seconds ${
                bootstrap?.claimExpiresAt
                  ? Math.max(0, Math.floor((bootstrap.claimExpiresAt.getTime() - now.getTime()) / 1000))
                  : -1
              }`,
            ],
          ),
        ]),
  ];

  return `${lines.join("\n\n")}\n`;
}

export type AlertWebhookPayload = {
  type: "mailbox_health" | "inbox_sla_breach" | string;
  workspaceId: string;
  mailboxId?: string | null;
  title: string;
  body?: string | null;
  link?: string | null;
  metadata?: Record<string, string | number | null | undefined>;
  occurredAt?: Date;
};

/**
 * Sends operational alerts to an operator-managed webhook. Delivery is best
 * effort and never throws, because a monitoring outage must not prevent the
 * durable in-app notification or the mailbox work that triggered it.
 */
export async function sendAlertWebhook(
  payload: AlertWebhookPayload,
  options: { url?: string; timeoutMs?: number } = {},
): Promise<boolean> {
  const url = (options.url ?? process.env.ALERT_WEBHOOK_URL ?? "").trim();
  if (!url) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    console.warn("[alert] ALERT_WEBHOOK_URL is not a valid URL");
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    console.warn("[alert] ALERT_WEBHOOK_URL must use http or https");
    return false;
  }

  const body = JSON.stringify({
    type: payload.type,
    workspaceId: payload.workspaceId,
    mailboxId: payload.mailboxId ?? null,
    title: payload.title,
    body: payload.body ?? null,
    link: payload.link ?? null,
    metadata: payload.metadata ?? {},
    occurredAt: (payload.occurredAt ?? new Date()).toISOString(),
  });

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Moonlight-CRM/alerts",
      },
      body,
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    // Drain the body so the connection can be reused; never log response text,
    // which may echo request details or secrets.
    await response.text().catch(() => "");
    if (!response.ok) {
      console.warn(`[alert] webhook rejected type=${payload.type} status=${response.status}`);
      return false;
    }
    return true;
  } catch (error) {
    // Do not log the URL, its query string or the request body.
    const name = error instanceof Error ? error.name : "unknown";
    console.warn(`[alert] webhook delivery failed type=${payload.type} error=${name}`);
    return false;
  }
}
