import crypto from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import nodemailer from "nodemailer";

export type SystemEmail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

/**
 * Sends transactional mail that is not tied to a workspace mailbox. Production
 * needs SMTP_URL (and usually SMTP_FROM). EMAIL_OUTBOX_DIR is for local/test
 * capture; without either, development logs the message instead of silently
 * claiming delivery.
 */
export async function sendSystemEmail(input: SystemEmail): Promise<void> {
  const smtpUrl = process.env.SMTP_URL?.trim();
  if (smtpUrl) {
    const transport = nodemailer.createTransport(smtpUrl);
    await transport.sendMail({
      from: process.env.SMTP_FROM?.trim() || "Moonlight CRM <no-reply@localhost>",
      to: input.to,
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
    });
    return;
  }

  const outbox = process.env.EMAIL_OUTBOX_DIR?.trim();
  if (outbox) {
    const directory = resolve(outbox);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, `${Date.now()}-${crypto.randomUUID()}.json`);
    writeFileSync(file, `${JSON.stringify({ ...input, createdAt: new Date().toISOString() }, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    return;
  }

  if (process.env.NODE_ENV !== "production") {
    // Local development and tests without a configured sender: the link is
    // visible in the server log, but no message is claimed as delivered.
    console.log(`[email] ${input.subject} -> ${input.to}\n${input.text}`);
    return;
  }
  throw new Error("Email delivery is not configured. Set SMTP_URL or EMAIL_OUTBOX_DIR.");
}
