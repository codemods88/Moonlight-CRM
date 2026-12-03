import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import "./env";
import { prisma } from "./prisma";
import { audit } from "../services/recordWrite";

const configuredOrigins = (process.env.TRUSTED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const trustedOrigins = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://*.agent37.app",
  "https://*.style.dev",
  "https://*.freebuff.app",
  "https://*.freebuff.site",
  "https://*.agent37.app",
  ...configuredOrigins,
];

export const auth = betterAuth({
  appName: "Moonlight CRM",
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  basePath: "/api/auth",
  trustedOrigins,
  database: prismaAdapter(prisma, { provider: "sqlite" }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    minPasswordLength: 6,
    autoSignIn: true,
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
        before: async (user) => ({
          data: {
            ...user,
            role: "member",
            jobTitle: null,
            teamId: null,
          },
        }),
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
        // Privacy: never persist visitor IP addresses or user agents.
        before: async (session) => ({
          data: {
            ...session,
            ipAddress: null,
            userAgent: null,
          },
        }),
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
