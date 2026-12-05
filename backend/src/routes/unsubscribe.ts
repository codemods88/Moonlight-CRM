import { Hono } from "hono";
import { prismaUnscoped } from "../lib/prisma";
import { verifyUnsubscribeToken } from "../lib/deliverability";

const unsubscribe = new Hono();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Public unsubscribe endpoint. The token is signed per workspace and address,
 * so no session is required and one link cannot unsubscribe anyone else.
 */
async function unsubscribeEmail(token: string): Promise<{ email: string; ok: boolean }> {
  const { workspaceId, email } = verifyUnsubscribeToken(token);
  const existing = await prismaUnscoped.emailSuppression.findUnique({
    where: { workspaceId_email: { workspaceId, email } },
    select: { scope: true },
  });
  // An opt-out only stops marketing mail; a prior hard bounce stays a full block.
  const scope = existing?.scope === "all" ? "all" : "marketing";
  await prismaUnscoped.emailSuppression.upsert({
    where: { workspaceId_email: { workspaceId, email } },
    create: {
      workspaceId,
      email,
      reason: "unsubscribe",
      scope,
      detail: "Unsubscribed from an email link.",
      source: "unsubscribe-link",
    },
    update: { reason: "unsubscribe", scope, detail: "Unsubscribed from an email link." },
  });
  return { email, ok: true };
}

unsubscribe.get("/unsubscribe/:token", async (c) => {
  try {
    const result = await unsubscribeEmail(c.req.param("token"));
    return c.html(
      `<!doctype html><html><head><meta charset="utf-8"><title>Unsubscribed</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
        `<h1>You are unsubscribed</h1><p>${escapeHtml(result.email)} will not receive further sequence email from this workspace.</p>` +
        `</body></html>`,
      200,
      { "Cache-Control": "no-store" },
    );
  } catch {
    return c.html(
      `<!doctype html><html><head><meta charset="utf-8"><title>Invalid link</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
        `<h1>This unsubscribe link is invalid or expired</h1><p>Ask the sender to remove your address.</p></body></html>`,
      400,
      { "Cache-Control": "no-store" },
    );
  }
});

// RFC 8058 one-click unsubscribe from a mail client.
unsubscribe.post("/unsubscribe/:token", async (c) => {
  try {
    await unsubscribeEmail(c.req.param("token"));
    return c.body(null, 204);
  } catch {
    return c.json({ error: "That unsubscribe link is invalid." }, 400);
  }
});

export default unsubscribe;
