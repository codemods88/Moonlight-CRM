import type { Context } from "hono";
import { auth } from "./auth";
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
export async function handleAuthRequest(c: Context) {
  const path = c.req.path;
  const isSignIn = path.endsWith("/sign-in/email");
  const isSignOut = path.endsWith("/sign-out");
  const requestForAudit = isSignIn ? c.req.raw.clone() : null;
  const sessionBefore = isSignOut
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
        await audited(
          audit(
            null,
            "auth.sign_in_failed",
            "user",
            null,
            "Failed sign-in attempt",
            { email: typeof attempt?.email === "string" ? attempt.email : null, status: response.status },
          ),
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
