import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prisma, prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { clearWorkspacePlan, setWorkspacePlan } from "../src/services/entitlements";
import { runMailboxRetention } from "../src/services/mailboxRetention";
import { sendOutboxEmail } from "../src/services/mailboxSender";
import { usagePeriod } from "../src/services/usage";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);

let admin: Session;
let workspaceId: string;
let mailboxId: string;

function mailboxPayload() {
  return {
    name: "Operations inbox",
    email: `operations.${run}@brightwavesolar.example`,
    fromName: "Moonlight Operations",
    username: `operations.${run}@brightwavesolar.example`,
    password: "app-password-123",
    smtpHost: "smtp.brightwavesolar.example",
    smtpPort: 587,
    smtpSecure: false,
    imapHost: "imap.brightwavesolar.example",
    imapPort: 993,
    imapSecure: true,
    folder: "INBOX",
    enabled: true,
    syncEnabled: false,
  };
}

beforeAll(async () => {
  await getTestServer();
  admin = await login(SUPER_ADMIN);
  const me = await apiJson<{ user: { workspaceId: string } }>(admin, "/api/me");
  workspaceId = me.user.workspaceId;
  await setWorkspacePlan({ workspaceId, planId: "growth", assignedById: admin.userId });
  const created = await apiJson<{ mailbox: { id: string } }>(admin, "/api/mailboxes", {
    method: "POST",
    json: mailboxPayload(),
  });
  mailboxId = created.mailbox.id;
});

afterAll(async () => {
  await prismaUnscoped.mailbox.deleteMany({ where: { workspaceId } }).catch(() => undefined);
  await prismaUnscoped.workspace
    .update({ where: { id: workspaceId }, data: { mailboxRetentionDays: null } })
    .catch(() => undefined);
  await prismaUnscoped.usageCounter.deleteMany({ where: { workspaceId, metric: "emails.sent" } }).catch(() => undefined);
  await setWorkspacePlan({ workspaceId, planId: "growth", assignedById: admin.userId }).catch(() => undefined);
});

describe("Mail Operations entitlement", () => {
  it("denies advanced routes on Core but keeps basic sending settings", async () => {
    await clearWorkspacePlan(workspaceId);

    const denied = [
      await request(admin, "/api/sequences"),
      await request(admin, "/api/mailboxes/health"),
      await request(admin, "/api/mailboxes/suppressions"),
      await request(admin, "/api/mailbox-quarantine"),
      await request(admin, "/api/attachment-quarantine"),
      await request(admin, `/api/mailboxes/${mailboxId}/access`),
      await request(admin, `/api/mailboxes/${mailboxId}/access/history`),
      await request(admin, `/api/mailboxes/${mailboxId}/export`),
      await request(admin, `/api/mailboxes/${mailboxId}/deliverability`, { method: "POST", json: {} }),
      await request(admin, "/api/mailboxes/settings", { method: "PATCH", json: { retentionDays: 30 } }),
      await request(admin, `/api/mailboxes/${mailboxId}`, {
        method: "PATCH",
        json: { routingStrategy: "round_robin" },
      }),
    ];
    for (const response of denied) {
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("Mail Operations");
    }

    const sendMode = await request(admin, "/api/mailboxes/settings", {
      method: "PATCH",
      json: { sendMode: "approval" },
    });
    expect(sendMode.status).toBe(200);
  });

  it("allows the same routes on Growth", async () => {
    await setWorkspacePlan({ workspaceId, planId: "growth", assignedById: admin.userId });

    const allowed = [
      await request(admin, "/api/sequences"),
      await request(admin, "/api/mailboxes/health"),
      await request(admin, "/api/mailboxes/suppressions"),
      await request(admin, "/api/mailbox-quarantine"),
      await request(admin, "/api/attachment-quarantine"),
      await request(admin, `/api/mailboxes/${mailboxId}/access`),
      await request(admin, "/api/mailboxes/settings", { method: "PATCH", json: { retentionDays: 30 } }),
    ];
    for (const response of allowed) expect(response.status).toBe(200);

    const missingMailbox = await request(admin, "/api/mailboxes/does-not-exist", {
      method: "PATCH",
      json: { routingStrategy: "round_robin" },
    });
    expect(missingMailbox.status).toBe(404);
  });

  it("skips retention purges until the workspace has Mail Operations", async () => {
    await setWorkspacePlan({ workspaceId, planId: "growth", assignedById: admin.userId });
    await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxRetentionDays: 1 } });
    const message = await runWithWorkspace(workspaceId, () =>
      prisma.message.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }),
    );
    expect(message).not.toBeNull();
    await runWithWorkspace(workspaceId, () =>
      prisma.message.update({
        where: { id: message!.id },
        data: { createdAt: new Date(Date.now() - 10 * 86_400_000) },
      }),
    );

    await clearWorkspacePlan(workspaceId);
    await runMailboxRetention(new Date());
    const kept = await runWithWorkspace(workspaceId, () =>
      prisma.message.findUnique({ where: { id: message!.id }, select: { id: true } }),
    );
    expect(kept).not.toBeNull();

    await setWorkspacePlan({ workspaceId, planId: "growth", assignedById: admin.userId });
    await runMailboxRetention(new Date());
    const removed = await runWithWorkspace(workspaceId, () =>
      prisma.message.findUnique({ where: { id: message!.id }, select: { id: true } }),
    );
    expect(removed).toBeNull();
  });

  it("stops sending when the monthly email allowance is exhausted", async () => {
    await clearWorkspacePlan(workspaceId);
    const period = usagePeriod();
    await prismaUnscoped.usageCounter.upsert({
      where: {
        workspaceId_metric_periodStart: {
          workspaceId,
          metric: "emails.sent",
          periodStart: period.start,
        },
      },
      create: {
        workspaceId,
        metric: "emails.sent",
        periodStart: period.start,
        periodEnd: period.end,
        quantity: 2_000,
      },
      update: { quantity: 2_000 },
    });

    const outbox = await runWithWorkspace(workspaceId, () =>
      prisma.emailOutbox.create({
        data: {
          workspaceId,
          mailboxId,
          toEmail: "quota@example.com",
          subject: "Quota check",
          body: "This message should stay queued for the next period.",
          kind: "manual",
          status: "queued",
        },
      }),
    );

    let delivered = false;
    const result = await runWithWorkspace(workspaceId, () =>
      sendOutboxEmail(outbox.id, async () => {
        delivered = true;
      }),
    );
    expect(delivered).toBe(false);
    expect(result?.status).toBe("failed");
    expect(result?.error).toContain("budget");
    expect(result?.failureType).toBe("retryable");
  });
});
