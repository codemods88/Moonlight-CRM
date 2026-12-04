import { betterAuth, APIError } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import "./env";
import { prismaUnscoped as prisma } from "./prisma";
import { databaseProvider } from "./database";
import { audit } from "../services/recordWrite";

const allowedSignupDomains = (process.env.SIGNUP_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((domain) => domain.trim().toLowerCase())
  .filter(Boolean);

const configuredOrigins = (process.env.TRUSTED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

type PasswordResetLink = { token: string; expiresAt: number };
const passwordResetLinks = new Map<string, PasswordResetLink>();

/** Takes the one-time link issued by the latest reset request without persisting it. */
export function takePasswordResetLink(userId: string): PasswordResetLink | null {
  const link = passwordResetLinks.get(userId);
  passwordResetLinks.delete(userId);
  if (!link || link.expiresAt <= Date.now()) return null;
  return link;
}

export function clearPasswordResetLink(userId: string): void {
  passwordResetLinks.delete(userId);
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
  database: prismaAdapter(prisma, { provider: databaseProvider() }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    minPasswordLength: 6,
    autoSignIn: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    sendResetPassword: async ({ user, token }) => {
      // The token is a credential. Keep it in memory for the admin who
      // requested it and never put it in the audit log or another database row.
      passwordResetLinks.set(user.id, {
        token,
        expiresAt: Date.now() + 60 * 60 * 1000,
      });
      await audit(
        user.id,
        "auth.password_reset_requested",
        "user",
        user.id,
        `Password reset link issued for ${user.email}`,
        { email: user.email },
      );
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 300,
    customRules: {
      "/sign-in/email": { window: 60, max: 50 },
      "/sign-up/email": { window: 60 * 60, max: 30 },
      "/request-password-reset": { window: 60 * 60, max: 10 },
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
          const user = await prisma.user.findUnique({
            where: { id: String(session.userId) },
            select: { disabledAt: true },
          });
          if (user?.disabledAt) {
            throw new APIError("FORBIDDEN", {
              message: "This account has been suspended. Contact an administrator.",
            });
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
