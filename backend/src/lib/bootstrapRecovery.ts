import { appendAuditEntry } from "../services/auditChain";
import { issuePasswordResetLink } from "./auth";
import { bootstrapAdminEmail } from "./emailVerification";
import { INSTANCE_BOOTSTRAP_ID, BOOTSTRAP_STATUS } from "./workspaceBootstrap";
import { prismaUnscoped } from "./prisma";

export class BootstrapRecoveryError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BootstrapRecoveryError";
    this.code = code;
  }
}

export type BootstrapRecoveryResult = {
  adminUserId: string;
  workspaceId: string;
  email: string;
  resetUrl: string;
  resetExpiresAt: string;
  rotated: boolean;
  reactivated: boolean;
};

function normalizeOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

async function appendRecoveryAudit(input: {
  workspaceId: string;
  adminUserId: string;
  action: "bootstrap.recovery_issued" | "bootstrap.recovery_refused";
  summary: string;
  metadata: Record<string, unknown>;
}): Promise<void> {
  await appendAuditEntry({
    workspaceId: input.workspaceId,
    // The operator runs this CLI with database access, not as an app session.
    actorId: null,
    action: input.action,
    entityType: "user",
    entityId: input.adminUserId,
    summary: input.summary,
    metadata: JSON.stringify(input.metadata),
  });
}

async function refuse(
  workspaceId: string,
  adminUserId: string,
  email: string,
  code: string,
  reason: string,
): Promise<never> {
  await appendRecoveryAudit({
    workspaceId,
    adminUserId,
    action: "bootstrap.recovery_refused",
    summary: `Refused first Super Admin recovery for ${email}`,
    metadata: { email, reason },
  }).catch(() => undefined);
  throw new BootstrapRecoveryError(code, reason);
}

/**
 * Re-issues the first Super Admin's recovery credential.
 *
 * This is deliberately not a second bootstrap path: it only operates on the
 * admin already recorded in InstanceBootstrap, never inserts a user, and
 * refuses when another active Super Admin exists. The old reset link is
 * replaced, MFA is cleared, and every existing session/API key is revoked.
 * The admin must sign in through the returned one-time link and enroll a new
 * authenticator before the CRM gate opens again.
 */
export async function issueFirstAdminRecovery(input: {
  email: string;
  origin: string;
}): Promise<BootstrapRecoveryResult> {
  const email = input.email.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new BootstrapRecoveryError("BOOTSTRAP_RECOVERY_EMAIL_INVALID", "Enter a valid owner email.");
  }

  const configuredOwner = bootstrapAdminEmail();
  if (configuredOwner && configuredOwner !== email) {
    throw new BootstrapRecoveryError(
      "BOOTSTRAP_RECOVERY_OWNER_MISMATCH",
      `BOOTSTRAP_ADMIN_EMAIL is configured for ${configuredOwner}; refusing to recover ${email}.`,
    );
  }

  const bootstrap = await prismaUnscoped.instanceBootstrap.findUnique({
    where: { id: INSTANCE_BOOTSTRAP_ID },
  });
  if (
    !bootstrap ||
    bootstrap.status !== BOOTSTRAP_STATUS.completed ||
    !bootstrap.workspaceId
  ) {
    throw new BootstrapRecoveryError(
      "BOOTSTRAP_RECOVERY_NOT_COMPLETED",
      "The first workspace bootstrap is not complete. Use bootstrap:provision or bootstrap:repair for an empty/orphaned instance.",
    );
  }

  // Older completed bootstrap rows predate adminUserId. Resolve their owner
  // by the requested email inside the bootstrap workspace, but never create a
  // replacement. A row with a bound id that no longer resolves is treated as
  // data loss, not as permission to bind a new account.
  const admin = bootstrap.adminUserId
    ? await prismaUnscoped.user.findUnique({ where: { id: bootstrap.adminUserId } })
    : await prismaUnscoped.user.findUnique({ where: { email } });
  if (!admin) {
    throw new BootstrapRecoveryError(
      bootstrap.adminUserId ? "BOOTSTRAP_RECOVERY_ADMIN_MISSING" : "BOOTSTRAP_RECOVERY_ADMIN_EMAIL_UNKNOWN",
      bootstrap.adminUserId
        ? "The bound first Super Admin account no longer exists. Restore the account from a backup; recovery never creates a replacement account."
        : `No account exists for ${email}. Recovery never creates a replacement account.`,
    );
  }
  if (admin.email.toLowerCase() !== email) {
    throw new BootstrapRecoveryError(
      "BOOTSTRAP_RECOVERY_EMAIL_MISMATCH",
      `The bound first Super Admin is ${admin.email}, not ${email}.`,
    );
  }
  if (admin.workspaceId && admin.workspaceId !== bootstrap.workspaceId) {
    throw new BootstrapRecoveryError(
      "BOOTSTRAP_RECOVERY_WORKSPACE_MISMATCH",
      `The account ${admin.email} belongs to workspace ${admin.workspaceId}, not ${bootstrap.workspaceId}.`,
    );
  }
  if (!bootstrap.adminUserId && !admin.disabledAt && admin.role !== "super_admin") {
    throw new BootstrapRecoveryError(
      "BOOTSTRAP_RECOVERY_ADMIN_NOT_BOUND",
      `The bootstrap row has no bound admin and ${admin.email} is not a Super Admin. Refusing to guess.`,
    );
  }

  const workspaceId = bootstrap.workspaceId;
  const [workspace, activeOthers, previousLink] = await Promise.all([
    prismaUnscoped.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } }),
    prismaUnscoped.user.count({
      where: {
        workspaceId,
        role: "super_admin",
        disabledAt: null,
        id: { not: admin.id },
      },
    }),
    prismaUnscoped.passwordResetLink.findUnique({
      where: { userId: admin.id },
      select: { id: true },
    }),
  ]);
  if (!workspace) {
    throw new BootstrapRecoveryError(
      "BOOTSTRAP_RECOVERY_WORKSPACE_MISSING",
      `The bootstrap workspace ${workspaceId} no longer exists. Use bootstrap:repair for an orphaned instance.`,
    );
  }
  if (activeOthers > 0) {
    await refuse(
      workspaceId,
      admin.id,
      email,
      "BOOTSTRAP_RECOVERY_SUPER_ADMIN_CONFLICT",
      "Another active Super Admin already exists. Recovery would create a second active Super Admin; suspend or demote the other Super Admin first.",
    );
  }

  const reactivated = Boolean(admin.disabledAt);
  try {
    await prismaUnscoped.$transaction(async (tx) => {
      // Re-check inside the transaction so a concurrent promotion cannot race
      // this recovery into a two-active-Super-Admin state.
      const racedOthers = await tx.user.count({
        where: {
          workspaceId,
          role: "super_admin",
          disabledAt: null,
          id: { not: admin.id },
        },
      });
      if (racedOthers > 0) {
        throw new BootstrapRecoveryError(
          "BOOTSTRAP_RECOVERY_SUPER_ADMIN_CONFLICT",
          "Another active Super Admin already exists. Recovery would create a second active Super Admin; suspend or demote the other Super Admin first.",
        );
      }

      await tx.twoFactor.deleteMany({ where: { userId: admin.id } });
      await tx.session.deleteMany({ where: { userId: admin.id } });
      await tx.apiKey.updateMany({
        where: { userId: admin.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.user.update({
        where: { id: admin.id },
        data: {
          workspaceId,
          role: "super_admin",
          disabledAt: null,
          twoFactorEnabled: false,
          bootstrapSetupRequired: true,
          bootstrapSetupCompletedAt: null,
        },
      });
      if (!bootstrap.adminUserId) {
        await tx.instanceBootstrap.update({
          where: { id: INSTANCE_BOOTSTRAP_ID },
          data: { adminUserId: admin.id },
        });
      }
      await tx.workspace.update({
        where: { id: workspaceId },
        data: { requireMfaForAdmins: true },
      });
    });
  } catch (error) {
    if (error instanceof BootstrapRecoveryError && error.code === "BOOTSTRAP_RECOVERY_SUPER_ADMIN_CONFLICT") {
      await appendRecoveryAudit({
        workspaceId,
        adminUserId: admin.id,
        action: "bootstrap.recovery_refused",
        summary: `Refused first Super Admin recovery for ${admin.email}`,
        metadata: { email: admin.email, reason: error.message },
      }).catch(() => undefined);
    }
    throw error;
  }

  const reset = await issuePasswordResetLink(admin.id);
  const rotated = Boolean(previousLink);
  const resetExpiresAt = new Date(reset.expiresAt).toISOString();

  await appendRecoveryAudit({
    workspaceId,
    adminUserId: admin.id,
    action: "bootstrap.recovery_issued",
    summary: rotated
      ? `Rotated first Super Admin recovery credential for ${admin.email}`
      : `Issued first Super Admin recovery credential for ${admin.email}`,
    metadata: {
      email: admin.email,
      previousRole: admin.role,
      previousMfaEnabled: admin.twoFactorEnabled,
      reactivated,
      rotated,
      sessionsRevoked: true,
      apiKeysRevoked: true,
      resetExpiresAt,
      activeSuperAdminsAfter: 1,
    },
  });

  return {
    adminUserId: admin.id,
    workspaceId,
    email: admin.email,
    resetUrl: `${normalizeOrigin(input.origin)}/reset-password?token=${encodeURIComponent(reset.token)}`,
    resetExpiresAt,
    rotated,
    reactivated,
  };
}
