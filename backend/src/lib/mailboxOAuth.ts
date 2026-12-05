import crypto from "node:crypto";
import { prisma } from "./prisma";
import { decryptMailboxSecret, encryptMailboxSecret } from "./mailboxCrypto";
import { HttpError } from "./http";
import { publishWorkspaceEvent } from "./events";

export type OAuthProvider = "google" | "microsoft";

type ProviderDefinition = {
  label: string;
  authUrl: string;
  tokenUrl: (tenant: string) => string;
  scope: string;
  extraAuthParams: Record<string, string>;
};

const PROVIDERS: Record<OAuthProvider, ProviderDefinition> = {
  google: {
    label: "Google Workspace / Gmail",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: () => "https://oauth2.googleapis.com/token",
    scope: "https://mail.google.com/ https://www.googleapis.com/auth/userinfo.email",
    extraAuthParams: { access_type: "offline", prompt: "consent" },
  },
  microsoft: {
    label: "Microsoft 365 / Outlook",
    authUrl: "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize",
    tokenUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scope:
      "offline_access https://outlook.office.com/SMTP.Send https://outlook.office.com/IMAP.AccessAsUser.All",
    extraAuthParams: {},
  },
};

export function normalizeOAuthProvider(value: unknown): OAuthProvider {
  const provider = String(value ?? "").toLowerCase();
  if (provider !== "google" && provider !== "microsoft") {
    throw new HttpError(400, "Choose Google or Microsoft for mailbox sign-in.");
  }
  return provider;
}

export function oauthProviderLabel(provider: string): string {
  return PROVIDERS[provider as OAuthProvider]?.label ?? provider;
}

export function appOrigin(): string {
  const configured = process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL;
  if (!configured) throw new HttpError(400, "Set APP_ORIGIN before connecting a mailbox with OAuth.");
  return configured.replace(/\/+$/, "");
}

export function oauthRedirectUri(origin = appOrigin()): string {
  return `${origin}/api/mailboxes/oauth/callback`;
}

function stateSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new HttpError(500, "BETTER_AUTH_SECRET is required for mailbox OAuth.");
  return secret;
}

type OAuthState = {
  mailboxId: string;
  userId: string;
  workspaceId: string;
  ts: number;
  /** Matches the single-use flow cookie set when the authorization URL is built. */
  nonce?: string;
};

export type OAuthFlow = {
  nonce: string;
  verifier: string;
  mailboxId: string;
  userId: string;
  workspaceId: string;
  ts: number;
};

export const OAUTH_FLOW_COOKIE = "mailbox_oauth_flow";

function signPayload(value: unknown): string {
  const payload = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  const signature = crypto.createHmac("sha256", stateSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyPayload<T>(value: string, now: number, isValid: (parsed: T) => boolean): T {
  const [payload, signature] = String(value ?? "").split(".");
  if (!payload || !signature) throw new HttpError(400, "The mailbox sign-in link is invalid.");
  const expected = crypto.createHmac("sha256", stateSecret()).update(payload).digest("base64url");
  const supplied = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (supplied.length !== wanted.length || !crypto.timingSafeEqual(supplied, wanted)) {
    throw new HttpError(400, "The mailbox sign-in link is invalid.");
  }
  let parsed: T;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T;
  } catch {
    throw new HttpError(400, "The mailbox sign-in link is invalid.");
  }
  if (!isValid(parsed)) throw new HttpError(400, "The mailbox sign-in link is invalid.");
  if (now - (parsed as { ts: number }).ts > 15 * 60_000) {
    throw new HttpError(400, "The mailbox sign-in link expired. Start again.");
  }
  return parsed;
}

export function signOAuthState(state: OAuthState): string {
  return signPayload(state);
}

export function verifyOAuthState(value: string, now = Date.now()): OAuthState {
  return verifyPayload<OAuthState>(
    value,
    now,
    (parsed) =>
      Boolean(
        parsed.mailboxId &&
          parsed.userId &&
          parsed.workspaceId &&
          typeof parsed.ts === "number" &&
          typeof parsed.nonce === "string",
      ),
  );
}

export function signOAuthFlow(flow: OAuthFlow): string {
  return signPayload(flow);
}

export function verifyOAuthFlow(value: string, now = Date.now()): OAuthFlow {
  return verifyPayload<OAuthFlow>(
    value,
    now,
    (parsed) =>
      Boolean(
        parsed.nonce &&
          parsed.verifier &&
          parsed.mailboxId &&
          parsed.userId &&
          parsed.workspaceId &&
          typeof parsed.ts === "number",
      ),
  );
}

/** S256 PKCE pair; the verifier never leaves the signed, HttpOnly flow cookie. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export async function getOAuthApp(workspaceId: string, provider: OAuthProvider) {
  return prisma.mailboxOAuthApp.findFirst({ where: { workspaceId, provider } });
}

export function authorizationUrl(
  app: { provider: string; clientId: string; tenantId: string | null },
  state: string,
  redirectUri = oauthRedirectUri(),
  codeChallenge: string | null = null,
): string {
  const provider = normalizeOAuthProvider(app.provider);
  const definition = PROVIDERS[provider];
  const tenant = app.tenantId?.trim() || "common";
  const url = new URL(definition.authUrl.replace("{tenant}", encodeURIComponent(tenant)));
  url.searchParams.set("client_id", app.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", definition.scope);
  url.searchParams.set("state", state);
  if (codeChallenge) {
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  for (const [key, value] of Object.entries(definition.extraAuthParams)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

/** Keeps provider error codes so callers can tell a permanent rejection from a network failure. */
export class OAuthTokenError extends HttpError {
  code: string | null;
  providerStatus: number;
  constructor(message: string, code: string | null, providerStatus: number) {
    super(400, message);
    this.code = code;
    this.providerStatus = providerStatus;
  }
}

const PERMANENT_REFRESH_ERRORS = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "consent_required",
  "interaction_required",
]);

export function isPermanentRefreshError(error: unknown): error is OAuthTokenError {
  if (!(error instanceof OAuthTokenError)) return false;
  return (
    (error.code !== null && PERMANENT_REFRESH_ERRORS.has(error.code)) ||
    error.providerStatus === 401 ||
    error.providerStatus === 403
  );
}

async function tokenRequest(
  provider: OAuthProvider,
  tenant: string,
  body: Record<string, string>,
): Promise<TokenResponse> {
  const definition = PROVIDERS[provider];
  const response = await fetch(definition.tokenUrl(tenant || "common"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(body),
  });
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || payload.error) {
    const detail = (payload.error_description || payload.error || `HTTP ${response.status}`).slice(0, 300);
    throw new OAuthTokenError(
      `Mailbox sign-in failed: ${detail}`,
      payload.error ?? null,
      response.status,
    );
  }
  if (!payload.access_token) throw new HttpError(400, "Mailbox sign-in did not return an access token.");
  return payload;
}

/**
 * Revokes a token at the provider where the provider supports it. Microsoft's
 * v2 endpoint has no token revocation API, so disconnecting only clears local
 * credentials there. Revocation is best effort and never blocks disconnect.
 */
export async function revokeOAuthToken(provider: OAuthProvider, token: string | null): Promise<boolean> {
  if (!token || provider !== "google") return false;
  try {
    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ token }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function notifyReauthentication(mailbox: {
  id?: string;
  workspaceId?: string;
  name?: string;
  email?: string;
}, provider: OAuthProvider): Promise<void> {
  const workspaceId = mailbox.workspaceId;
  const mailboxId = mailbox.id;
  if (!workspaceId || !mailboxId) return;
  const day = new Date().toISOString().slice(0, 10);
  const admins = await prisma.user.findMany({
    where: { workspaceId, role: "super_admin", disabledAt: null },
    select: { id: true },
  });
  for (const admin of admins) {
    const dedupeKey = `mailbox-reauth:${mailboxId}:${admin.id}:${day}`;
    const notification = await prisma.notification.upsert({
      where: { dedupeKey },
      create: {
        workspaceId,
        userId: admin.id,
        type: "mailbox_reauth_required",
        title: `Reconnect ${mailbox.name ?? mailbox.email ?? "mailbox"}`,
        body: `The ${provider} sign-in for this mailbox was rejected. Reconnect it to resume sending and syncing.`,
        link: `/settings?tab=mailboxes&mailbox=${mailboxId}`,
        mailboxId,
        dedupeKey,
      },
      update: {},
    });
    await publishWorkspaceEvent(
      workspaceId,
      "notification",
      { id: notification.id },
      { userId: admin.id },
    );
  }
}

export async function exchangeAuthorizationCode(
  app: { provider: string; clientId: string; clientSecretCiphertext: string; tenantId: string | null },
  code: string,
  redirectUri = oauthRedirectUri(),
  codeVerifier: string | null = null,
): Promise<TokenResponse> {
  const provider = normalizeOAuthProvider(app.provider);
  return tokenRequest(provider, app.tenantId ?? "common", {
    grant_type: "authorization_code",
    code,
    client_id: app.clientId,
    client_secret: decryptMailboxSecret(app.clientSecretCiphertext),
    redirect_uri: redirectUri,
    ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
  });
}

export type MailboxAuthRow = {
  id?: string;
  workspaceId?: string;
  name?: string;
  email?: string;
  authType?: string;
  username: string;
  passwordCiphertext: string;
  oauthProvider?: string | null;
  oauthRefreshCiphertext?: string | null;
  oauthAccessCiphertext?: string | null;
  oauthExpiresAt?: Date | null;
};

/** Resolves SMTP/IMAP credentials, refreshing an OAuth access token when needed. */
export async function mailboxAuth(
  mailbox: MailboxAuthRow,
): Promise<{ user: string; pass?: string; accessToken?: string; type: "password" | "oauth" }> {
  if (mailbox.authType !== "oauth") {
    return { user: mailbox.username, pass: decryptMailboxSecret(mailbox.passwordCiphertext), type: "password" };
  }
  const provider = normalizeOAuthProvider(mailbox.oauthProvider);
  const refreshToken = mailbox.oauthRefreshCiphertext
    ? decryptMailboxSecret(mailbox.oauthRefreshCiphertext)
    : null;
  if (!refreshToken) throw new HttpError(400, "Reconnect this mailbox: its sign-in expired.");

  const stillValid =
    mailbox.oauthAccessCiphertext &&
    mailbox.oauthExpiresAt &&
    mailbox.oauthExpiresAt.getTime() > Date.now() + 60_000;
  if (stillValid) {
    return {
      user: mailbox.username,
      accessToken: decryptMailboxSecret(mailbox.oauthAccessCiphertext as string),
      type: "oauth",
    };
  }

  const app = await prisma.mailboxOAuthApp.findFirst({
    where: { workspaceId: (mailbox as { workspaceId?: string }).workspaceId, provider },
  });
  if (!app) throw new HttpError(400, "The OAuth application for this mailbox was removed. Reconnect it.");
  let token: TokenResponse;
  try {
    token = await tokenRequest(provider, app.tenantId ?? "common", {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: app.clientId,
      client_secret: decryptMailboxSecret(app.clientSecretCiphertext),
    });
  } catch (error) {
    if (isPermanentRefreshError(error)) {
      // A rejected refresh token needs a human to reconnect the mailbox. Notify
      // owners once per day instead of retrying the same dead token forever.
      await notifyReauthentication(mailbox, provider).catch(() => undefined);
      throw new HttpError(400, "Reconnect this mailbox: its OAuth sign-in was rejected.");
    }
    throw error;
  }
  const mailboxId = mailbox.id;
  const expiresAt = token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null;
  if (mailboxId) {
    await prisma.mailbox.update({
      where: { id: mailboxId },
      data: {
        oauthAccessCiphertext: encryptMailboxSecret(token.access_token as string),
        oauthExpiresAt: expiresAt,
        ...(token.refresh_token
          ? { oauthRefreshCiphertext: encryptMailboxSecret(token.refresh_token) }
          : {}),
      },
    });
  }
  return { user: mailbox.username, accessToken: token.access_token as string, type: "oauth" };
}

export function providerOptions() {
  return (Object.keys(PROVIDERS) as OAuthProvider[]).map((provider) => ({
    provider,
    label: PROVIDERS[provider].label,
  }));
}
