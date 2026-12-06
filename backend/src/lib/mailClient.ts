import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { assertSafeMailHost } from "./mailboxValidation";
import { mailboxAuth } from "./mailboxOAuth";

export type MailboxConnection = {
  id: string;
  workspaceId: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
  passwordCiphertext: string;
  authType?: string;
  oauthProvider?: string | null;
  oauthRefreshCiphertext?: string | null;
  oauthAccessCiphertext?: string | null;
  oauthExpiresAt?: Date | null;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  folder: string;
};

async function smtpTransport(mailbox: MailboxConnection) {
  const auth = await mailboxAuth(mailbox);
  return nodemailer.createTransport({
    host: mailbox.smtpHost,
    port: mailbox.smtpPort,
    secure: mailbox.smtpSecure,
    requireTLS: !mailbox.smtpSecure,
    auth:
      auth.type === "oauth"
        ? { type: "OAuth2", user: auth.user, accessToken: auth.accessToken }
        : { user: auth.user, pass: auth.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: { minVersion: "TLSv1.2" },
    logger: false,
    debug: false,
  });
}

/** Builds an unconnected IMAP client with the mailbox's current credentials. */
export async function imapClient(
  mailbox: MailboxConnection,
  options: { disableAutoIdle?: boolean } = {},
): Promise<ImapFlow> {
  await assertSafeMailHost(mailbox.imapHost);
  const auth = await mailboxAuth(mailbox);
  return new ImapFlow({
    host: mailbox.imapHost,
    port: mailbox.imapPort,
    secure: mailbox.imapSecure,
    // Without STARTTLS, an imapSecure=false mailbox would send credentials in
    // cleartext. STARTTLS also protects servers that advertise it on 143.
    ...(mailbox.imapSecure ? {} : { doSTARTTLS: true }),
    tls: { minVersion: "TLSv1.2" },
    auth:
      auth.type === "oauth"
        ? { user: auth.user, accessToken: auth.accessToken }
        : { user: auth.user, pass: auth.pass },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
    // The sync path uses automatic IDLE. A dedicated watcher calls idle()
    // itself, so it must disable the automatic version to avoid two loops.
    ...(options.disableAutoIdle ? { disableAutoIdle: true } : {}),
    logger: false,
  });
}

export async function testSmtpConnection(mailbox: MailboxConnection): Promise<void> {
  await assertSafeMailHost(mailbox.smtpHost);
  const transport = await smtpTransport(mailbox);
  try {
    await transport.verify();
  } finally {
    transport.close();
  }
}

export async function testImapConnection(mailbox: MailboxConnection): Promise<void> {
  await assertSafeMailHost(mailbox.imapHost);
  const client = await imapClient(mailbox);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(mailbox.folder || "INBOX");
    lock.release();
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export type SendAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
};

export type SendMailInput = {
  to: string;
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  messageId: string;
  inReplyTo?: string | null;
  references?: string | null;
  html?: string | null;
  fromEmail?: string | null;
  attachments?: SendAttachment[];
  headers?: Record<string, string>;
};

/** Rejects header injection through user-supplied names and addresses. */
function safeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").slice(0, 998);
}

export async function deliverMail(mailbox: MailboxConnection, input: SendMailInput): Promise<void> {
  await assertSafeMailHost(mailbox.smtpHost);
  const transport = await smtpTransport(mailbox);
  try {
    await transport.sendMail({
      from: { name: safeHeader(mailbox.fromName), address: input.fromEmail || mailbox.email },
      replyTo: mailbox.replyTo ?? undefined,
      to: safeHeader(input.to),
      ...(input.cc?.length ? { cc: input.cc.map(safeHeader).join(", ") } : {}),
      ...(input.bcc?.length ? { bcc: input.bcc.map(safeHeader).join(", ") } : {}),
      subject: safeHeader(input.subject),
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      messageId: safeHeader(input.messageId),
      inReplyTo: input.inReplyTo ? safeHeader(input.inReplyTo) : undefined,
      references: input.references ? safeHeader(input.references) : undefined,
      ...(input.attachments?.length
        ? {
            attachments: input.attachments.map((attachment) => ({
              filename: safeHeader(attachment.filename),
              content: attachment.content,
              contentType: attachment.contentType,
            })),
          }
        : {}),
      ...(input.headers
        ? { headers: Object.fromEntries(Object.entries(input.headers).map(([key, value]) => [safeHeader(key), safeHeader(value)])) }
        : {}),
    });
  } finally {
    transport.close();
  }
}
