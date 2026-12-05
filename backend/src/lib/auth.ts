import crypto from "node:crypto";
import { betterAuth, APIError } from "better-auth";
import { twoFactor } from "better-auth/plugins";
import { hashPassword } from "better-auth/crypto";
import { prismaAdapter } from "better-auth/adapters/prisma";
import "./env";
import { prismaUnscoped } from "./prisma";
import { databaseProvider } from "./database";
import { audit } from "../services/recordWrite";
import { sendSystemEmail } from "../services/systemEmail";
import { emailVerificationSendingEnabled } from "./emailVerification";

const allowedSignupDomains = (process.env.SIGNUP_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((domain) => domain.trim().toLowerCase())
  .filter(Boolean);

const configuredOrigins = (process.env.TRUSTED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

type PasswordResetLink = { token: string; expiresAt: number };
const RESET_LINK_TTL_MS = 60 * 60 * 1000;

function resetLinkKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required to encrypt password reset links.");
  return crypto.createHash("sha256").update(secret).digest();
}

/** AES-256-GCM keeps the credential unreadable if the database is exposed. */
function encryptResetToken(token: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", resetLinkKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
}

function decryptResetToken(payload: string): string {
  const [version, ivValue, tagValue, ciphertextValue] = payload.split(".");
  if (version !== "v1" || !ivValue || !tagValue || ciphertextValue === undefined) {
    throw new Error("Unknown password reset token format.");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", resetLinkKey(), Buffer.from(ivValue, "base64url"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export class ResetTokenError extends Error {}

/**
 * Creates the opaque token embedded in an admin-issued reset URL. The random
 * secret is encrypted at rest; the user id prefix only lets the reset endpoint
 * find the matching row without storing a reversible token index.
 */
export async function issuePasswordResetLink(userId: string): Promise<PasswordResetLink> {
  const secret = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + RESET_LINK_TTL_MS);
  const ciphertext = encryptResetToken(secret);
  await prismaUnscoped.$transaction([
    // Invalidate any public Better Auth reset verifications for this user.
    prismaUnscoped.verification.deleteMany({
      where: { value: userId, identifier: { startsWith: "reset-password:" } },
    }),
    prismaUnscoped.passwordResetLink.deleteMany({ where: { expiresAt: { lte: new Date() } } }),
    prismaUnscoped.passwordResetLink.upsert({
      where: { userId },
      create: { userId, ciphertext, expiresAt },
      update: { ciphertext, expiresAt },
    }),
  ]);
  return { token: `${userId}.${secret}`, expiresAt: expiresAt.getTime() };
}

/** Validates an admin-issued token, updates the credential password and revokes sessions. */
export async function resetPasswordWithToken(token: string, newPassword: string): Promise<string> {
  const separator = token.indexOf(".");
  const userId = separator > 0 ? token.slice(0, separator) : "";
  const suppliedSecret = separator > 0 ? token.slice(separator + 1) : "";
  if (!userId || !suppliedSecret) throw new ResetTokenError("Invalid reset token.");

  const row = await prismaUnscoped.passwordResetLink.findUnique({ where: { userId } });
  if (!row || row.expiresAt.getTime() <= Date.now()) {
    if (row) await prismaUnscoped.passwordResetLink.deleteMany({ where: { id: row.id } });
    throw new ResetTokenError("This reset link is invalid or has expired.");
  }
  let expectedSecret: string;
  try {
    expectedSecret = decryptResetToken(row.ciphertext);
  } catch {
    await prismaUnscoped.passwordResetLink.deleteMany({ where: { id: row.id } });
    throw new ResetTokenError("This reset link is invalid or has expired.");
  }
  const expected = Buffer.from(expectedSecret);
  const supplied = Buffer.from(suppliedSecret);
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
    throw new ResetTokenError("This reset link is invalid or has expired.");
  }

  const user = await prismaUnscoped.user.findUnique({ where: { id: userId } });
  if (!user || user.disabledAt) throw new ResetTokenError("This account is not available.");
  const account = await prismaUnscoped.account.findFirst({
    where: { userId, providerId: "credential" },
  });
  if (!account) throw new ResetTokenError("This account does not have a password.");

  const password = await hashPassword(newPassword);
  await prismaUnscoped.$transaction([
    prismaUnscoped.account.update({ where: { id: account.id }, data: { password } }),
    prismaUnscoped.session.deleteMany({ where: { userId } }),
    prismaUnscoped.apiKey.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
    prismaUnscoped.passwordResetLink.deleteMany({ where: { userId } }),
    prismaUnscoped.verification.deleteMany({
      where: { value: userId, identifier: { startsWith: "reset-password:" } },
    }),
  ]);
  await audit(user.id, "auth.password_reset_completed", "user", user.id, "Password reset completed", {
    email: user.email,
  });
  return userId;
}

/** Removes the stored link and any stale Better Auth reset verifications for the user. */
export async function clearPasswordResetLink(userId: string): Promise<void> {
  await prismaUnscoped.$transaction([
    prismaUnscoped.passwordResetLink.deleteMany({ where: { userId } }),
    prismaUnscoped.verification.deleteMany({
      where: { value: userId, identifier: { startsWith: "reset-password:" } },
    }),
  ]);
}

export const trustedOrigins = Array.from(
  new Set(
    [
      ...(process.env.NODE_ENV === "production"
        ? []
        : ["http://localhost:3000", "http://127.0.0.1:3000"]),
      process.env.APP_ORIGIN,
      process.env.BETTER_AUTH_URL,
      ...configuredOrigins,
    ]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.trim().replace(/\/+$/, "")),
  ),
);

export const auth = betterAuth({
  appName: "Moonlight CRM",
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  basePath: "/api/auth",
  trustedOrigins,
  // Password resets are issued by admins and completed through the account
  // routes, so Better Auth never needs to persist its plaintext verification
  // token. Keep its public reset endpoints closed.
  disabledPaths: ["/request-password-reset", "/reset-password"],
  database: prismaAdapter(prismaUnscoped, { provider: databaseProvider() }),
  emailAndPassword: {
    enabled: true,
    // Sign-in remains possible so an unverified member can resend the link;
    // workspace creation and invite acceptance enforce verification.
    requireEmailVerification: false,
    minPasswordLength: 12,
    autoSignIn: true,
  },
  emailVerification: {
    sendOnSignUp: true,
    expiresIn: 60 * 60,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      // Fresh installs without a mail sender cannot verify addresses. Do not
      // throw during signup when delivery is unavailable.
      if (!emailVerificationSendingEnabled()) return;
      await sendSystemEmail({
        to: user.email,
        subject: "Verify your Moonlight CRM email address",
        text: `Hello ${user.name},\n\nVerify your email address to create or join a Moonlight workspace:\n\n${url}\n\nThis link expires in one hour. If you did not create this account, ignore this message.`,
      });
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 300,
    customRules: {
      "/sign-in/email": { window: 60, max: 50 },
      "/sign-up/email": { window: 60 * 60, max: 30 },
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 12,
    cookieCache: { enabled: false },
  },
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "member",
        input: false,
      },
      jobTitle: { type: "string", required: false, input: false },
      teamId: { type: "string", required: false, input: false },
    },
  },
  plugins: [
    twoFactor({
      issuer: "Moonlight CRM",
      skipVerificationOnEnable: false,
      accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 900 },
    }),
  ],
  databaseHooks: {
    user: {
      create: {
        // Public registration can never grant elevated access.
        before: async (user) => {
          const email = String(user.email ?? "").toLowerCase();
          if (
            allowedSignupDomains.length > 0 &&
            !allowedSignupDomains.some((domain) => email.endsWith(`@${domain}`))
          ) {
            throw new APIError("BAD_REQUEST", {
              message: "Signups are limited to approved email domains.",
            });
          }
          return {
            data: {
              ...user,
              role: "member",
              jobTitle: null,
              teamId: null,
            },
          };
        },
        after: async (user) => {
          await audit(
            user.id,
            "user.signup",
            "user",
            user.id,
            `New member ${user.name} signed up (${user.email})`,
          );
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const user = await prismaUnscoped.user.findUnique({
            where: { id: String(session.userId) },
            select: { disabledAt: true },
          });
          if (user?.disabledAt) {
            throw new APIError("FORBIDDEN", {
              message: "This account has been suspended. Contact an administrator.",
            });
          }
          // Cap concurrent sessions per member before creating the new one.
          // Oldest sessions are revoked first, so a forgotten device cannot
          // keep an account unlocked.
          const configured = Number(process.env.SESSION_MAX_ACTIVE ?? 10);
          const max = Number.isFinite(configured)
            ? Math.min(100, Math.max(1, Math.floor(configured)))
            : 10;
          const existing = await prismaUnscoped.session.findMany({
            where: { userId: String(session.userId) },
            orderBy: { createdAt: "asc" },
            select: { id: true },
          });
          const excess = existing.length - (max - 1);
          if (excess > 0) {
            const revoked = await prismaUnscoped.session.deleteMany({
              where: { id: { in: existing.slice(0, excess).map((row) => row.id) } },
            });
            if (revoked.count) {
              await audit(
                String(session.userId),
                "auth.sessions_pruned",
                "user",
                String(session.userId),
                `Revoked ${revoked.count} older session(s) above the concurrent-session cap`,
                { revoked: revoked.count, limit: max },
              ).catch(() => undefined);
            }
          }
          // Privacy: never persist visitor IP addresses or user agents.
          return {
            data: {
              ...session,
              ipAddress: null,
              userAgent: null,
            },
          };
        },
        after: async (session) => {
          // A durable security trail for every new sign-in, including MFA
          // completions. No IP or user agent is stored (see the before hook).
          await audit(
            String(session.userId),
            "auth.session_created",
            "user",
            String(session.userId),
            "New sign-in session created",
          ).catch(() => undefined);
        },
      },
    },
  },
  advanced: {
    useSecureCookies: (process.env.BETTER_AUTH_URL ?? "").startsWith("https://"),
    defaultCookieAttributes: {
      sameSite: "lax",
      httpOnly: true,
      path: "/",
    },
  },
});
