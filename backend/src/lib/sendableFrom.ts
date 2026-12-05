import { HttpError } from "./http";

/**
 * From addresses may only be the mailbox itself or one of its configured
 * aliases. This is shared by draft edits and the send path so a stored draft
 * cannot bypass the mailbox identity rules.
 */
export function assertSendableFrom(
  mailbox: { email: string; aliases: string | null },
  fromEmail?: string | null,
): string | null {
  if (!fromEmail) return null;
  const value = fromEmail.trim().toLowerCase();
  if (value === mailbox.email.toLowerCase()) return mailbox.email;
  let aliases: string[] = [];
  try {
    const parsed = mailbox.aliases ? (JSON.parse(mailbox.aliases) as unknown) : [];
    if (Array.isArray(parsed)) {
      aliases = parsed.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean);
    }
  } catch {
    aliases = [];
  }
  if (!aliases.includes(value)) {
    throw new HttpError(400, "Choose the mailbox address or one of its verified aliases as the sender.");
  }
  return value;
}
