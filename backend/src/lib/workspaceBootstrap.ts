import crypto from "node:crypto";
import { emailVerificationPolicy, type EmailVerificationSetting } from "./emailVerification";
import { prismaUnscoped } from "./prisma";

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

/** Constant-time setup-token check; an unset token means the check is open. */
export function setupTokenMatches(supplied: unknown): boolean {
  const expected = process.env.SETUP_TOKEN?.trim();
  if (!expected) return true;
  if (typeof supplied !== "string" || !supplied) return false;
  const actual = Buffer.from(supplied);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}
