/**
 * Email verification policy.
 *
 * bootstrap (default): verification is required, except that an unverified
 * account may create the first workspace while the instance has none. Set
 * SETUP_TOKEN to require a setup secret for that first workspace.
 * required: always require verification.
 * disabled: never require verification. This is the explicit unsafe opt-out
 * for open, unverified signups.
 */
export type EmailVerificationSetting = "bootstrap" | "required" | "disabled";

export type EmailVerificationPolicy = {
  setting: EmailVerificationSetting;
  required: boolean;
  deliveryConfigured: boolean;
  setupTokenConfigured: boolean;
};

export type SetupWarningCode =
  | "BOOTSTRAP_WORKSPACE_OPEN"
  | "EMAIL_DELIVERY_NOT_CONFIGURED"
  | "EMAIL_VERIFICATION_DISABLED";

export type SetupWarning = {
  code: SetupWarningCode;
  title: string;
  message: string;
  action: string;
};

export function emailVerificationPolicy(): EmailVerificationPolicy {
  const raw = (process.env.REQUIRE_EMAIL_VERIFICATION ?? "bootstrap").trim().toLowerCase();
  const setting: EmailVerificationSetting =
    ["1", "true", "yes", "on", "required"].includes(raw)
      ? "required"
      : ["0", "false", "no", "off", "disabled"].includes(raw)
        ? "disabled"
        : "bootstrap";
  return {
    setting,
    required: setting !== "disabled",
    deliveryConfigured: Boolean(
      process.env.SMTP_URL?.trim() || process.env.EMAIL_OUTBOX_DIR?.trim(),
    ),
    setupTokenConfigured: Boolean(process.env.SETUP_TOKEN?.trim()),
  };
}

export function emailVerificationRequired(): boolean {
  return emailVerificationPolicy().required;
}

/** Verification messages are only useful when a sender is configured. */
export function emailVerificationSendingEnabled(): boolean {
  const policy = emailVerificationPolicy();
  return policy.required && policy.deliveryConfigured;
}

/**
 * Returns operator-facing warnings for the current policy and workspace count.
 * The first-workspace warning only applies before the instance is bootstrapped;
 * the delivery warning only applies once that bootstrap path is no longer open.
 */
export function emailVerificationWarnings(workspaceCount: number): SetupWarning[] {
  const policy = emailVerificationPolicy();

  if (policy.setting === "disabled") {
    return [
      {
        code: "EMAIL_VERIFICATION_DISABLED",
        title: "Email verification is disabled",
        message: "Open signups can create workspaces without verifying their email addresses.",
        action: "Set REQUIRE_EMAIL_VERIFICATION=bootstrap or true to restore verification.",
      },
    ];
  }

  if (policy.setting === "bootstrap" && workspaceCount === 0) {
    if (policy.setupTokenConfigured) return [];
    return [
      {
        code: "BOOTSTRAP_WORKSPACE_OPEN",
        title: "First workspace is open for bootstrap",
        message:
          "This instance has no workspaces and SETUP_TOKEN is not set. The first unverified account can create the first workspace and become its Super Admin.",
        action:
          "Create the first workspace now, or set SETUP_TOKEN before exposing this instance publicly.",
      },
    ];
  }

  if (!policy.deliveryConfigured) {
    return [
      {
        code: "EMAIL_DELIVERY_NOT_CONFIGURED",
        title: "Email delivery is not configured",
        message:
          workspaceCount === 0
            ? "Email verification is required, but no SMTP_URL or EMAIL_OUTBOX_DIR is configured, so the first workspace cannot be created."
            : "Email verification is required for new users, but no SMTP_URL or EMAIL_OUTBOX_DIR is configured, so they cannot verify or create workspaces.",
        action:
          "Configure email delivery, or set REQUIRE_EMAIL_VERIFICATION=false to explicitly allow open unverified signups.",
      },
    ];
  }

  return [];
}
