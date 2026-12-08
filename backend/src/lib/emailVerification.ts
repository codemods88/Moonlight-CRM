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
export type EmailDeliveryMode = "smtp" | "outbox" | "none";

export type EmailVerificationPolicy = {
  setting: EmailVerificationSetting;
  required: boolean;
  deliveryConfigured: boolean;
  deliveryMode: EmailDeliveryMode;
  setupTokenConfigured: boolean;
};

export type SetupWarningCode =
  | "BOOTSTRAP_WORKSPACE_OPEN"
  | "BOOTSTRAP_OWNER_EMAIL_MISSING"
  | "BOOTSTRAP_OWNER_EMAIL_INVALID"
  | "EMAIL_DELIVERY_NOT_CONFIGURED"
  | "EMAIL_DELIVERY_OUTBOX_ONLY"
  | "EMAIL_VERIFICATION_DISABLED"
  | "SETUP_TOKEN_WEAK";

export type SetupWarning = {
  code: SetupWarningCode;
  title: string;
  message: string;
  action: string;
};

const MIN_SETUP_TOKEN_LENGTH = 16;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The real owner bound to the one-time first-workspace setup. */
export function bootstrapAdminEmail(): string | null {
  const value = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  return value || null;
}

export function bootstrapAdminEmailValid(email: string | null): boolean {
  return Boolean(email && EMAIL_PATTERN.test(email));
}

function configuredSetting(): EmailVerificationSetting {
  const raw = (process.env.REQUIRE_EMAIL_VERIFICATION ?? "bootstrap").trim().toLowerCase();
  if (!raw || raw === "bootstrap") return "bootstrap";
  if (["1", "true", "yes", "on", "required"].includes(raw)) return "required";
  if (["0", "false", "no", "off", "disabled"].includes(raw)) return "disabled";
  throw new Error(
    `REQUIRE_EMAIL_VERIFICATION must be bootstrap, required, or disabled (received "${raw}").`,
  );
}

export function emailVerificationPolicy(): EmailVerificationPolicy {
  const setting = configuredSetting();
  const smtpConfigured = Boolean(process.env.SMTP_URL?.trim());
  const outboxConfigured = Boolean(process.env.EMAIL_OUTBOX_DIR?.trim());
  return {
    setting,
    required: setting !== "disabled",
    deliveryConfigured: smtpConfigured || outboxConfigured,
    deliveryMode: smtpConfigured ? "smtp" : outboxConfigured ? "outbox" : "none",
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
 * A production deployment must not expose a fresh instance without either a
 * setup token or an explicit acknowledgement that the first-signup window is
 * intentionally open. This turns the startup warning into a fail-closed check.
 */
export function productionBootstrapError(workspaceCount: number): string | null {
  if (process.env.NODE_ENV !== "production" || workspaceCount > 0) return null;
  const setupToken = process.env.SETUP_TOKEN?.trim() ?? "";
  if (setupToken) {
    if (setupToken.length < MIN_SETUP_TOKEN_LENGTH) {
      return `Refusing to start: SETUP_TOKEN must be at least ${MIN_SETUP_TOKEN_LENGTH} characters in production.`;
    }
    const ownerEmail = bootstrapAdminEmail();
    if (!ownerEmail) {
      return "Refusing to start: set BOOTSTRAP_ADMIN_EMAIL to the real owner's email so the first Super Admin is bound to that identity.";
    }
    if (!bootstrapAdminEmailValid(ownerEmail)) {
      return "Refusing to start: BOOTSTRAP_ADMIN_EMAIL must be a valid email address.";
    }
    return null;
  }
  if ((process.env.ALLOW_OPEN_BOOTSTRAP ?? "").trim().toLowerCase() === "true") return null;
  return (
    "Refusing to start: this production instance has no workspace and SETUP_TOKEN is not set. " +
    "Set SETUP_TOKEN (recommended), pre-create the first workspace, or set " +
    "ALLOW_OPEN_BOOTSTRAP=true to explicitly allow the first public signup to become Super Admin."
  );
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

  const warnings: SetupWarning[] = [];
  const setupToken = process.env.SETUP_TOKEN?.trim() ?? "";

  if (policy.setting === "bootstrap" && workspaceCount === 0) {
    if (!setupToken) {
      warnings.push({
        code: "BOOTSTRAP_WORKSPACE_OPEN",
        title: "First workspace is open for bootstrap",
        message:
          "This instance has no workspaces and SETUP_TOKEN is not set. The first unverified account can create the first workspace and become its Super Admin.",
        action:
          "Create the first workspace now, or set SETUP_TOKEN before exposing this instance publicly.",
      });
    } else if (setupToken.length < MIN_SETUP_TOKEN_LENGTH) {
      warnings.push({
        code: "SETUP_TOKEN_WEAK",
        title: "Setup token is short",
        message: `SETUP_TOKEN is shorter than ${MIN_SETUP_TOKEN_LENGTH} characters and may be guessable.`,
        action: "Use a long random setup token, for example: openssl rand -base64 32",
      });
    }

    const ownerEmail = bootstrapAdminEmail();
    if (setupToken && !ownerEmail) {
      warnings.push({
        code: "BOOTSTRAP_OWNER_EMAIL_MISSING",
        title: "Bootstrap owner email is not set",
        message:
          "The first workspace can be claimed by any account that knows the setup token because BOOTSTRAP_ADMIN_EMAIL is not configured.",
        action: "Set BOOTSTRAP_ADMIN_EMAIL to the real Super Admin's email before exposing this instance.",
      });
    } else if (ownerEmail && !bootstrapAdminEmailValid(ownerEmail)) {
      warnings.push({
        code: "BOOTSTRAP_OWNER_EMAIL_INVALID",
        title: "Bootstrap owner email is invalid",
        message: "BOOTSTRAP_ADMIN_EMAIL is not a valid email address, so the first workspace cannot be claimed.",
        action: "Set BOOTSTRAP_ADMIN_EMAIL to the real Super Admin's email address.",
      });
    }
  }

  if (!policy.deliveryConfigured && (workspaceCount > 0 || policy.setting !== "bootstrap")) {
    warnings.push({
      code: "EMAIL_DELIVERY_NOT_CONFIGURED",
      title: "Email delivery is not configured",
      message:
        workspaceCount === 0
          ? "Email verification is required, but no SMTP_URL or EMAIL_OUTBOX_DIR is configured, so the first workspace cannot be created."
          : "Email verification is required for new users, but no SMTP_URL or EMAIL_OUTBOX_DIR is configured, so they cannot verify or create workspaces.",
      action:
        "Set SMTP_URL (or EMAIL_OUTBOX_DIR) in the server environment and restart the API. A mailbox added under Settings → Mailboxes sends CRM mail only and does not deliver verification email. Alternatively set REQUIRE_EMAIL_VERIFICATION=false to explicitly allow open unverified signups.",
    });
  } else if (policy.deliveryMode === "outbox" && process.env.NODE_ENV === "production") {
    warnings.push({
      code: "EMAIL_DELIVERY_OUTBOX_ONLY",
      title: "Verification email is only written to an outbox",
      message:
        "EMAIL_OUTBOX_DIR is configured without SMTP_URL. Verification messages are captured on disk instead of delivered to users.",
      action: "Set SMTP_URL for real email delivery, or use a process that delivers this outbox.",
    });
  }

  return warnings;
}
