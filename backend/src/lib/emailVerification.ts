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
export type EmailVerificationPolicy = {
  setting: "auto" | "required" | "disabled";
  required: boolean;
  deliveryConfigured: boolean;
  autoDisabled: boolean;
};

export type SetupWarning = {
  code: "EMAIL_VERIFICATION_AUTO_DISABLED";
  title: string;
  message: string;
  action: string;
};

export function emailVerificationPolicy(): EmailVerificationPolicy {
  const raw = (process.env.REQUIRE_EMAIL_VERIFICATION ?? "auto").trim().toLowerCase();
  const setting: EmailVerificationPolicy["setting"] =
    ["1", "true", "yes", "on", "required"].includes(raw)
      ? "required"
      : ["0", "false", "no", "off", "disabled"].includes(raw)
        ? "disabled"
        : "auto";
  const deliveryConfigured = Boolean(
    process.env.SMTP_URL?.trim() || process.env.EMAIL_OUTBOX_DIR?.trim(),
  );
  const required = setting === "required" || (setting === "auto" && deliveryConfigured);
  return {
    setting,
    required,
    deliveryConfigured,
    // Explicitly disabling verification is a deliberate choice and does not
    // warn. Auto-disabling it on an install with no sender does.
    autoDisabled: setting === "auto" && !deliveryConfigured,
  };
}

export function emailVerificationRequired(): boolean {
  return emailVerificationPolicy().required;
}

export function emailVerificationSetupWarning(): SetupWarning | null {
  if (!emailVerificationPolicy().autoDisabled) return null;
  return {
    code: "EMAIL_VERIFICATION_AUTO_DISABLED",
    title: "Email verification is disabled",
    message:
      "No SMTP_URL or EMAIL_OUTBOX_DIR is configured, so unverified accounts can create workspaces.",
    action:
      "Configure email delivery, or set REQUIRE_EMAIL_VERIFICATION=true to require verification.",
  };
}
