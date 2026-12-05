import { prisma } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { normalizeEmailAddress, type SuppressionReason } from "../lib/deliverability";

export type DlpRule = { label: string; pattern: string; action: "block" | "warn" };

const FALLBACK_RULES: DlpRule[] = [
  { label: "Payment card number", pattern: "\\b(?:\\d[ -]*?){13,16}\\b", action: "warn" },
];

export type SuppressionScope = "marketing" | "transactional";

/**
 * Marketing opt-outs must not stop a support reply. Hard suppressions (bounces)
 * block every send; marketing suppressions only block sequence/marketing mail.
 */
export async function findSuppression(
  workspaceId: string,
  email: string,
  purpose: SuppressionScope = "transactional",
) {
  const row = await prisma.emailSuppression.findFirst({
    where: { workspaceId, email: normalizeEmailAddress(email) },
  });
  if (!row) return null;
  if (purpose === "transactional" && row.scope !== "all") return null;
  return row;
}

export async function findSuppressedRecipient(
  workspaceId: string,
  emails: string[],
  purpose: SuppressionScope = "transactional",
) {
  for (const email of new Set(emails.map(normalizeEmailAddress).filter(Boolean))) {
    const row = await findSuppression(workspaceId, email, purpose);
    if (row) return row;
  }
  return null;
}

export async function addSuppression(input: {
  workspaceId: string;
  email: string;
  reason: SuppressionReason;
  scope?: "all" | "marketing";
  detail?: string | null;
  source?: string | null;
  createdById?: string | null;
}) {
  const email = normalizeEmailAddress(input.email);
  const requested =
    input.scope ?? (input.reason === "unsubscribe" || input.reason === "complaint" ? "marketing" : "all");
  const existing = await prisma.emailSuppression.findUnique({
    where: { workspaceId_email: { workspaceId: input.workspaceId, email } },
    select: { scope: true },
  });
  // A hard suppression must never be downgraded by a later marketing opt-out.
  const scope = existing?.scope === "all" ? "all" : requested;
  return prisma.emailSuppression.upsert({
    where: { workspaceId_email: { workspaceId: input.workspaceId, email } },
    create: {
      workspaceId: input.workspaceId,
      email,
      reason: input.reason,
      scope,
      detail: input.detail ?? null,
      source: input.source ?? null,
      createdById: input.createdById ?? null,
    },
    update: {
      reason: input.reason,
      scope,
      detail: input.detail ?? null,
      source: input.source ?? null,
    },
  });
}

export async function removeSuppression(workspaceId: string, email: string) {
  await prisma.emailSuppression.deleteMany({
    where: { workspaceId, email: normalizeEmailAddress(email) },
  });
}

/**
 * Sending limits count recent sent rows plus in-flight claims. A second worker
 * must see the first worker's `sending` row or both can exceed the limit.
 */
export async function mailboxRateLimit(
  mailboxId: string,
  limits: { maxPerHour: number | null; maxPerDay: number | null },
  now = new Date(),
): Promise<{ limited: boolean; reason?: string; retryAt?: Date }> {
  const countSince = (since: Date) =>
    prisma.emailOutbox.count({
      where: {
        mailboxId,
        OR: [
          { status: "sent", sentAt: { gte: since } },
          { status: "sending", lastAttemptAt: { gte: since } },
        ],
      },
    });
  if (limits.maxPerHour) {
    const count = await countSince(new Date(now.getTime() - 60 * 60_000));
    if (count >= limits.maxPerHour) {
      return {
        limited: true,
        reason: `This mailbox reached its hourly limit of ${limits.maxPerHour} messages.`,
        retryAt: new Date(now.getTime() + 15 * 60_000),
      };
    }
  }
  if (limits.maxPerDay) {
    const count = await countSince(new Date(now.getTime() - 24 * 60 * 60_000));
    if (count >= limits.maxPerDay) {
      return {
        limited: true,
        reason: `This mailbox reached its daily limit of ${limits.maxPerDay} messages.`,
        retryAt: new Date(now.getTime() + 60 * 60_000),
      };
    }
  }
  return { limited: false };
}

function parseRules(value: string | null | undefined): DlpRule[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => (entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .map((entry) => ({
        label: String(entry.label ?? "Rule").slice(0, 80),
        pattern: String(entry.pattern ?? "").slice(0, 300),
        action: entry.action === "block" ? ("block" as const) : ("warn" as const),
      }))
      .filter((rule) => rule.pattern.length > 0);
  } catch {
    return [];
  }
}

export async function workspaceDlpRules(workspaceId: string): Promise<DlpRule[]> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { mailboxDlpRules: true },
  });
  return parseRules(workspace?.mailboxDlpRules);
}

export async function checkDlp(workspaceId: string, content: string): Promise<{ rule: DlpRule; match: string } | null> {
  const configured = await workspaceDlpRules(workspaceId);
  for (const rule of [...configured, ...FALLBACK_RULES]) {
    try {
      const match = content.match(new RegExp(rule.pattern, "i"));
      if (match) return { rule, match: match[0].slice(0, 80) };
    } catch {
      // A malformed custom rule must not block all mail.
    }
  }
  return null;
}

export function signatureText(mailbox: { signature: string | null }, user?: { emailSignature: string | null } | null) {
  const signature = mailbox.signature?.trim() || user?.emailSignature?.trim();
  return signature || null;
}

/** Adds the signature once, below a blank line. */
export function applySignature(body: string, signature: string | null): string {
  if (!signature) return body;
  if (body.includes(signature)) return body;
  return `${body.replace(/\s+$/, "")}\n\n${signature}`;
}

/** HTML mail clients ignore the text part, so the signature needs its own copy. */
export function applySignatureHtml(html: string | null, signature: string | null): string | null {
  if (!html || !signature) return html;
  if (html.includes(signature)) return html;
  const escaped = signature
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\n/g, "<br />");
  return `${html}<div style="margin-top:16px;color:inherit">${escaped}</div>`;
}

export function assertNotSuppressed(reason: string | null | undefined) {
  if (reason) throw new HttpError(400, `This address is suppressed (${reason}). Remove it from Settings before sending.`);
}
