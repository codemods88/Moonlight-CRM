import crypto from "node:crypto";
import { emailVerificationPolicy, type EmailVerificationSetting } from "./emailVerification";
import { prismaUnscoped } from "./prisma";

const BOOTSTRAP_LEASE = "workspace-bootstrap";
const BOOTSTRAP_LEASE_MS = 5 * 60_000;

function uniqueConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

export type WorkspaceCreationAccess = {
  policy: EmailVerificationSetting;
  verificationRequired: boolean;
  bootstrapAllowed: boolean;
  setupTokenRequired: boolean;
  deliveryConfigured: boolean;
};

/**
 * Decides whether this account may create a workspace without verifying email.
 * Only the bootstrap policy grants that exception, and only while the instance
 * has no workspace at all.
 */
export async function workspaceCreationAccess(user: {
  emailVerified: boolean;
}): Promise<WorkspaceCreationAccess> {
  const policy = emailVerificationPolicy();
  if (policy.setting === "disabled") {
    return {
      policy: policy.setting,
      verificationRequired: false,
      bootstrapAllowed: false,
      setupTokenRequired: false,
      deliveryConfigured: policy.deliveryConfigured,
    };
  }
  if (user.emailVerified) {
    return {
      policy: policy.setting,
      verificationRequired: false,
      bootstrapAllowed: false,
      setupTokenRequired: false,
      deliveryConfigured: policy.deliveryConfigured,
    };
  }
  if (policy.setting === "bootstrap" && (await prismaUnscoped.workspace.count()) === 0) {
    return {
      policy: policy.setting,
      verificationRequired: false,
      bootstrapAllowed: true,
      setupTokenRequired: policy.setupTokenConfigured,
      deliveryConfigured: policy.deliveryConfigured,
    };
  }
  return {
    policy: policy.setting,
    verificationRequired: true,
    bootstrapAllowed: false,
    setupTokenRequired: false,
    deliveryConfigured: policy.deliveryConfigured,
  };
}

/**
 * Claims the one allowed first-workspace bootstrap slot. The JobLease primary
 * key makes the create atomic across processes; the owner token lets a failed
 * request release only its own claim.
 */
export async function claimWorkspaceBootstrap(): Promise<string | null> {
  const token = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + BOOTSTRAP_LEASE_MS);
  try {
    await prismaUnscoped.jobLease.create({
      data: { name: BOOTSTRAP_LEASE, ownerId: token, expiresAt },
    });
    return token;
  } catch (error) {
    if (!uniqueConflict(error)) throw error;
    // A crashed request may leave an expired claim; take it over exactly once.
    const claimed = await prismaUnscoped.jobLease.updateMany({
      where: { name: BOOTSTRAP_LEASE, expiresAt: { lt: now } },
      data: { ownerId: token, expiresAt },
    });
    return claimed.count === 1 ? token : null;
  }
}

export async function releaseWorkspaceBootstrap(token: string): Promise<void> {
  await prismaUnscoped.jobLease
    .deleteMany({ where: { name: BOOTSTRAP_LEASE, ownerId: token } })
    .catch(() => undefined);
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
