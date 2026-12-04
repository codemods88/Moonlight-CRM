import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { decryptMailboxPassword } from "./mailboxCrypto";
import { assertSafeMailHost } from "./mailboxValidation";

export type MailboxConnection = {
  id: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
  passwordCiphertext: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  folder: string;
};

function smtpTransport(mailbox: MailboxConnection) {
  return nodemailer.createTransport({
    host: mailbox.smtpHost,
    port: mailbox.smtpPort,
    secure: mailbox.smtpSecure,
    requireTLS: !mailbox.smtpSecure,
    auth: { user: mailbox.username, pass: decryptMailboxPassword(mailbox.passwordCiphertext) },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: { minVersion: "TLSv1.2" },
    logger: false,
    debug: false,
  });
}

export async function testSmtpConnection(mailbox: MailboxConnection): Promise<void> {
  await assertSafeMailHost(mailbox.smtpHost);
  const transport = smtpTransport(mailbox);
  try {
    await transport.verify();
  } finally {
    transport.close();
  }
}

export async function testImapConnection(mailbox: MailboxConnection): Promise<void> {
  await assertSafeMailHost(mailbox.imapHost);
  const client = new ImapFlow({
    host: mailbox.imapHost,
    port: mailbox.imapPort,
    secure: mailbox.imapSecure,
    auth: { user: mailbox.username, pass: decryptMailboxPassword(mailbox.passwordCiphertext) },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    logger: false,
  });
  try {
    await client.connect();
    const lock = await client.getMailboxLock(mailbox.folder || "INBOX");
    lock.release();
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export type SendMailInput = {
  to: string;
  subject: string;
  text: string;
  messageId: string;
  inReplyTo?: string | null;
  references?: string | null;
};

export async function deliverMail(mailbox: MailboxConnection, input: SendMailInput): Promise<void> {
  await assertSafeMailHost(mailbox.smtpHost);
  const transport = smtpTransport(mailbox);
  try {
    await transport.sendMail({
      from: { name: mailbox.fromName, address: mailbox.email },
      replyTo: mailbox.replyTo ?? undefined,
      to: input.to,
      subject: input.subject,
      text: input.text,
      messageId: input.messageId,
      inReplyTo: input.inReplyTo ?? undefined,
      references: input.references ?? undefined,
    });
  } finally {
    transport.close();
  }
}
