/**
 * Email verification is only enforceable when the instance can deliver or
 * capture verification messages. A fresh self-hosted install has no SMTP
 * sender yet, so blocking the first workspace would make onboarding
 * impossible. Operators can force the policy either way.
 *
 * auto (default): require verification only when SMTP_URL or
 * EMAIL_OUTBOX_DIR is configured.
 * true: always require it.
 * false: never require it.
 */
export function emailVerificationRequired(): boolean {
  const setting = (process.env.REQUIRE_EMAIL_VERIFICATION ?? "auto").trim().toLowerCase();
  if (["1", "true", "yes", "on", "required"].includes(setting)) return true;
  if (["0", "false", "no", "off", "disabled"].includes(setting)) return false;
  return Boolean(process.env.SMTP_URL?.trim() || process.env.EMAIL_OUTBOX_DIR?.trim());
}
