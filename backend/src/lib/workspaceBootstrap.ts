import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  bootstrapAdminEmail,
  bootstrapAdminEmailValid,
  emailVerificationPolicy,
  type EmailDeliveryMode,
  type EmailVerificationSetting,
} from "./emailVerification";
import { prismaUnscoped } from "./prisma";

export const INSTANCE_BOOTSTRAP_ID = "instance";
export const BOOTSTRAP_STATUS = {
  claiming: "claiming",
  completed: "completed",
  failed: "failed",
} as const;
export type BootstrapStatus = (typeof BOOTSTRAP_STATUS)[keyof typeof BOOTSTRAP_STATUS];

const BOOTSTRAP_CLAIM_MS = 5 * 60_000;

function uniqueConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

export class BootstrapClaimLostError extends Error {
  constructor() {
    super("The first-workspace bootstrap claim is no longer owned by this request.");
    this.name = "BootstrapClaimLostError";
  }
}

export type WorkspaceCreationAccess = {
  policy: EmailVerificationSetting;
  verificationRequired: boolean;
  /** True when this request must acquire the one-shot first-workspace claim. */
  bootstrapAllowed: boolean;
  setupTokenRequired: boolean;
  deliveryConfigured: boolean;
  deliveryMode: EmailDeliveryMode;
  firstWorkspace: boolean;
  bootstrapInProgress: boolean;
  bootstrapOwnerConfigured: boolean;
  bootstrapOwnerMatches: boolean;
};

async function bootstrapSnapshot() {
  const [workspaceCount, bootstrap] = await Promise.all([
    prismaUnscoped.workspace.count(),
    prismaUnscoped.instanceBootstrap.findUnique({
      where: { id: INSTANCE_BOOTSTRAP_ID },
      select: {
        status: true,
        claimExpiresAt: true,
        workspaceId: true,
      },
    }),
  ]);
  return { workspaceCount, bootstrap };
}

/**
 * Decides whether this account may create a workspace without verifying email.
 * The first workspace is the only bootstrap exception, and it is now claimed by
 * verified and unverified accounts alike so a verified request cannot race an
 * unverified one into creating a second "first" workspace.
 */
export async function workspaceCreationAccess(user: {
  email: string;
  emailVerified: boolean;
}): Promise<WorkspaceCreationAccess> {
  const policy = emailVerificationPolicy();
  const ownerEmail = bootstrapAdminEmail();
  const bootstrapOwnerConfigured = Boolean(ownerEmail);
  const bootstrapOwnerMatches =
    !bootstrapOwnerConfigured ||
    (bootstrapAdminEmailValid(ownerEmail) && user.email.trim().toLowerCase() === ownerEmail);
  const { workspaceCount, bootstrap } = await bootstrapSnapshot();
  const completed = bootstrap?.status === BOOTSTRAP_STATUS.completed && Boolean(bootstrap.workspaceId);
  const firstWorkspace = workspaceCount === 0 && !completed;
  const bootstrapInProgress =
    firstWorkspace &&
    bootstrap?.status === BOOTSTRAP_STATUS.claiming &&
    Boolean(bootstrap.claimExpiresAt && bootstrap.claimExpiresAt.getTime() > Date.now());

  if (policy.setting === "disabled" || user.emailVerified) {
    return {
      policy: policy.setting,
      verificationRequired: false,
      bootstrapAllowed: firstWorkspace,
      setupTokenRequired: firstWorkspace && policy.setupTokenConfigured,
      deliveryConfigured: policy.deliveryConfigured,
      deliveryMode: policy.deliveryMode,
      firstWorkspace,
      bootstrapInProgress,
      bootstrapOwnerConfigured,
      bootstrapOwnerMatches,
    };
  }

  if (policy.setting === "bootstrap" && firstWorkspace) {
    return {
      policy: policy.setting,
      verificationRequired: false,
      bootstrapAllowed: true,
      setupTokenRequired: policy.setupTokenConfigured,
      deliveryConfigured: policy.deliveryConfigured,
      deliveryMode: policy.deliveryMode,
      firstWorkspace,
      bootstrapInProgress,
      bootstrapOwnerConfigured,
      bootstrapOwnerMatches,
    };
  }

  return {
    policy: policy.setting,
    verificationRequired: true,
    bootstrapAllowed: false,
    setupTokenRequired: false,
    deliveryConfigured: policy.deliveryConfigured,
    deliveryMode: policy.deliveryMode,
    firstWorkspace,
    bootstrapInProgress,
    bootstrapOwnerConfigured,
    bootstrapOwnerMatches,
  };
}

/**
 * Claims the one allowed first-workspace bootstrap slot. The fixed primary key
 * makes the insert atomic across processes. A failed or expired claim can be
 * taken over, but a completed claim never reopens.
 */
export async function claimWorkspaceBootstrap(): Promise<string | null> {
  const token = crypto.randomUUID();
  const now = new Date();
  const claimExpiresAt = new Date(now.getTime() + BOOTSTRAP_CLAIM_MS);
  try {
    await prismaUnscoped.instanceBootstrap.create({
      data: {
        id: INSTANCE_BOOTSTRAP_ID,
        status: BOOTSTRAP_STATUS.claiming,
        claimToken: token,
        claimedAt: now,
        claimExpiresAt,
      },
    });
    return token;
  } catch (error) {
    if (!uniqueConflict(error)) throw error;
  }

  // A crashed request leaves a claiming row until it expires. A failed request
  // writes status=failed so the next attempt does not wait for the timeout.
  const claimed = await prismaUnscoped.instanceBootstrap.updateMany({
    where: {
      id: INSTANCE_BOOTSTRAP_ID,
      OR: [
        { status: BOOTSTRAP_STATUS.failed },
        { status: BOOTSTRAP_STATUS.claiming, claimExpiresAt: { lt: now } },
      ],
    },
    data: {
      status: BOOTSTRAP_STATUS.claiming,
      claimToken: token,
      claimedAt: now,
      claimExpiresAt,
      workspaceId: null,
      adminUserId: null,
      setupTokenConsumedAt: null,
      completedAt: null,
      lastError: null,
    },
  });
  return claimed.count === 1 ? token : null;
}

/**
 * Finalizes the claim inside the same transaction that creates the workspace
 * and links its first user. If the claim expired or was taken over, the
 * conditional update fails and the whole workspace creation rolls back.
 */
export async function finalizeWorkspaceBootstrap(
  tx: Prisma.TransactionClient,
  token: string,
  workspaceId: string,
  adminUserId?: string,
): Promise<void> {
  const completed = await tx.instanceBootstrap.updateMany({
    where: {
      id: INSTANCE_BOOTSTRAP_ID,
      status: BOOTSTRAP_STATUS.claiming,
      claimToken: token,
      claimExpiresAt: { gt: new Date() },
    },
    data: {
      status: BOOTSTRAP_STATUS.completed,
      claimToken: null,
      claimExpiresAt: null,
      workspaceId,
      adminUserId: adminUserId ?? null,
      setupTokenConsumedAt: new Date(),
      completedAt: new Date(),
      lastError: null,
    },
  });
  if (completed.count !== 1) throw new BootstrapClaimLostError();
}

/** Release only this request's claim; a stolen or completed claim is untouched. */
export async function failWorkspaceBootstrap(token: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await prismaUnscoped.instanceBootstrap
    .updateMany({
      where: {
        id: INSTANCE_BOOTSTRAP_ID,
        status: BOOTSTRAP_STATUS.claiming,
        claimToken: token,
      },
      data: {
        status: BOOTSTRAP_STATUS.failed,
        claimToken: null,
        claimExpiresAt: null,
        lastError: message.slice(0, 1000),
      },
    })
    .catch(() => undefined);
}

/** Operator/tooling view of the current singleton bootstrap row. */
export async function instanceBootstrapState() {
  return prismaUnscoped.instanceBootstrap.findUnique({
    where: { id: INSTANCE_BOOTSTRAP_ID },
  });
}

/**
 * Releases the first Super Admin only after MFA is active. The conditional
 * update makes concurrent requests safe and prevents a client from clearing
 * the gate without actually enrolling a second factor.
 */
export async function completeBootstrapSetupIfMfaEnabled(
  user: {
    id: string;
    bootstrapSetupRequired: boolean;
    twoFactorEnabled: boolean;
  },
  workspaceId?: string | null,
): Promise<boolean> {
  if (!user.bootstrapSetupRequired || !user.twoFactorEnabled) return false;
  return prismaUnscoped.$transaction(async (tx) => {
    const completed = await tx.user.updateMany({
      where: {
        id: user.id,
        bootstrapSetupRequired: true,
        twoFactorEnabled: true,
      },
      data: {
        bootstrapSetupRequired: false,
        bootstrapSetupCompletedAt: new Date(),
      },
    });
    if (completed.count !== 1) return false;
    // Keep MFA mandatory after the initial setup. If the account later
    // disables its factor, the existing admin MFA gate blocks CRM access
    // until it is re-enrolled.
    if (workspaceId) {
      await tx.workspace.updateMany({
        where: { id: workspaceId },
        data: { requireMfaForAdmins: true },
      });
    }
    return true;
  });
}

/** Constant-time setup-token check; an unset token means the check is open. */
export function setupTokenMatches(supplied: unknown): boolean {
  const expected = process.env.SETUP_TOKEN?.trim();
  if (!expected) return true;
  if (typeof supplied !== "string" || !supplied) return false;
  const actual = Buffer.from(supplied);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}
