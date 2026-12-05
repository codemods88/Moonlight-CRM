/**
 * Re-encrypts mailbox credentials under the current MAILBOX_ENCRYPTION_KEY.
 *
 * Rotation procedure:
 *  1. Set MAILBOX_ENCRYPTION_KEY to the new key.
 *  2. Set MAILBOX_ENCRYPTION_KEY_PREVIOUS to the old key.
 *  3. Run `bun run mailbox:rotate-keys` (add --dry-run first if you like).
 *  4. Remove MAILBOX_ENCRYPTION_KEY_PREVIOUS once every row reports current.
 */
import { prismaUnscoped } from "../backend/src/lib/prisma";
import { needsMailboxReencryption, reencryptMailboxSecret } from "../backend/src/lib/mailboxCrypto";

const dryRun = process.argv.includes("--dry-run");

function rotate(value: string | null | undefined): { value: string | null; rotated: boolean } {
  if (!value) return { value: value ?? null, rotated: false };
  if (!needsMailboxReencryption(value)) return { value, rotated: false };
  if (dryRun) return { value, rotated: true };
  return { value: reencryptMailboxSecret(value).payload, rotated: true };
}

const mailboxes = await prismaUnscoped.mailbox.findMany({
  select: {
    id: true,
    email: true,
    passwordCiphertext: true,
    oauthRefreshCiphertext: true,
    oauthAccessCiphertext: true,
  },
});
let rotated = 0;
for (const mailbox of mailboxes) {
  const password = rotate(mailbox.passwordCiphertext);
  const refresh = rotate(mailbox.oauthRefreshCiphertext);
  const access = rotate(mailbox.oauthAccessCiphertext);
  if (!password.rotated && !refresh.rotated && !access.rotated) continue;
  rotated += 1;
  if (!dryRun) {
    await prismaUnscoped.mailbox.update({
      where: { id: mailbox.id },
      data: {
        passwordCiphertext: password.value as string,
        oauthRefreshCiphertext: refresh.value,
        oauthAccessCiphertext: access.value,
      },
    });
  }
  console.log(`${dryRun ? "would rotate" : "rotated"} ${mailbox.email}`);
}

const apps = await prismaUnscoped.mailboxOAuthApp.findMany({
  select: { id: true, provider: true, clientSecretCiphertext: true },
});
let rotatedApps = 0;
for (const app of apps) {
  const secret = rotate(app.clientSecretCiphertext);
  if (!secret.rotated) continue;
  rotatedApps += 1;
  if (!dryRun) {
    await prismaUnscoped.mailboxOAuthApp.update({
      where: { id: app.id },
      data: { clientSecretCiphertext: secret.value as string },
    });
  }
  console.log(`${dryRun ? "would rotate" : "rotated"} ${app.provider} OAuth app`);
}

console.log(
  `${dryRun ? "Dry run: " : ""}${rotated} mailbox(es) and ${rotatedApps} OAuth app(s) ${
    dryRun ? "need rotation" : "rotated"
  }.`,
);
process.exit(0);
