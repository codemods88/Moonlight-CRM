import type { Context } from "hono";
import { auth } from "./auth";
import { prismaUnscoped } from "./prisma";
import { audit } from "../services/recordWrite";

function audited(promise: Promise<unknown>) {
  return promise.catch((error) => {
    console.error("[auth] audit failed", error instanceof Error ? error.message : error);
  });
}

/**
 * Proxies Better Auth through the Hono API and records sign-in/out security
 * events. Passwords and session tokens are never logged.
 */
const TWO_FACTOR_ACTIONS: Array<{ suffix: string; action: string; summary: string }> = [
  { suffix: "/two-factor/enable", action: "auth.mfa_enrollment_started", summary: "Started MFA enrollment" },
  { suffix: "/two-factor/disable", action: "auth.mfa_disabled", summary: "Disabled multi-factor authentication" },
  {
    suffix: "/two-factor/generate-backup-codes",
    action: "auth.mfa_backup_codes_regenerated",
    summary: "Regenerated MFA backup codes",
  },
  { suffix: "/two-factor/verify-totp", action: "auth.mfa_challenge", summary: "Authenticator challenge" },
  { suffix: "/two-factor/verify-otp", action: "auth.mfa_challenge", summary: "Authenticator challenge" },
  {
    suffix: "/two-factor/verify-backup-code",
    action: "auth.mfa_challenge",
    summary: "Backup-code challenge",
  },
];

function twoFactorAction(path: string, ok: boolean) {
  const match = TWO_FACTOR_ACTIONS.find((entry) => path.endsWith(entry.suffix));
  if (!match) return null;
  const challenge = match.action === "auth.mfa_challenge";
  return {
    action: challenge ? (ok ? "auth.mfa_challenge_succeeded" : "auth.mfa_challenge_failed") : match.action,
    summary: `${match.summary} ${ok ? "succeeded" : "failed"}`,
  };
}

export async function handleAuthRequest(c: Context) {
  const path = c.req.path;
  const isSignIn = path.endsWith("/sign-in/email");
  const isSignOut = path.endsWith("/sign-out");
  const isTwoFactor = path.includes("/two-factor/");
  const requestForAudit = isSignIn ? c.req.raw.clone() : null;
  const sessionBefore = isSignOut || isTwoFactor
    ? await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null)
    : null;

  const response = await auth.handler(c.req.raw);

  try {
    if (isSignIn) {
      if (response.ok) {
        const body = (await response.clone().json().catch(() => null)) as
          | { user?: { id?: string; email?: string } }
          | null;
        if (body?.user?.id) {
          await audited(
            audit(body.user.id, "auth.signed_in", "user", body.user.id, "Signed in with email and password", {
              method: "email",
            }),
          );
        }
      } else {
        const attempt = (await requestForAudit?.json().catch(() => null)) as { email?: string } | null;
        const attemptedEmail =
          typeof attempt?.email === "string" ? attempt.email.trim().toLowerCase() : null;
        // Attribute the failure to the attempted account's workspace so tenant
        // admins can see attacks against their own users.
        const attemptedUser = attemptedEmail
          ? await prismaUnscoped.user
              .findUnique({ where: { email: attemptedEmail }, select: { workspaceId: true } })
              .catch(() => null)
          : null;
        await audited(
          audit(
            null,
            "auth.sign_in_failed",
            "user",
            null,
            "Failed sign-in attempt",
            { email: attemptedEmail, status: response.status },
            attemptedUser?.workspaceId ?? null,
          ),
        );
      }
    }

    if (isTwoFactor) {
      const auditEntry = twoFactorAction(path, response.ok);
      if (auditEntry) {
        let actorId = sessionBefore?.user?.id ?? null;
        let email: string | undefined;
        if (response.ok && path.includes("/verify-")) {
          const body = (await response.clone().json().catch(() => null)) as
            | { user?: { id?: string; email?: string } }
            | null;
          actorId = body?.user?.id ?? actorId;
          email = body?.user?.email;
        }
        await audited(
          audit(actorId, auditEntry.action, "user", actorId, auditEntry.summary, {
            method: "totp",
            ...(email ? { email } : {}),
          }),
        );
      }
    }

    if (isSignOut && response.ok && sessionBefore?.user?.id) {
      await audited(
        audit(
          sessionBefore.user.id,
          "auth.signed_out",
          "user",
          sessionBefore.user.id,
          "Signed out",
        ),
      );
    }
  } catch (error) {
    console.error("[auth] audit error", error instanceof Error ? error.message : error);
  }

  return response;
}
