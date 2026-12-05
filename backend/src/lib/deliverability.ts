import crypto from "node:crypto";
import dns from "node:dns/promises";
import { HttpError } from "./http";

export const SUPPRESSION_REASONS = ["bounce", "complaint", "unsubscribe", "manual"] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase();
}

export type DeliverabilityCheck = {
  domain: string;
  spf: { ok: boolean; record: string | null; detail: string };
  dmarc: { ok: boolean; record: string | null; policy: string | null; detail: string };
  dkim: { ok: boolean; detail: string };
  checkedAt: string;
};

/**
 * Checks the DNS records that decide whether a shared mailbox can deliver at
 * volume. DKIM selectors are provider-specific, so this reports what it can
 * prove rather than guessing a selector.
 */
export async function checkDeliverability(email: string): Promise<DeliverabilityCheck> {
  const domain = normalizeEmailAddress(email).split("@")[1];
  if (!domain) throw new HttpError(400, "That mailbox address has no domain.");
  const checkedAt = new Date().toISOString();

  const txt = async (name: string): Promise<string[]> => {
    try {
      return (await dns.resolveTxt(name)).map((chunks) => chunks.join(""));
    } catch {
      return [];
    }
  };

  const rootRecords = await txt(domain);
  const spfRecord = rootRecords.find((record) => /^v=spf1\b/i.test(record.trim())) ?? null;
  const spf = spfRecord
    ? {
        ok: true,
        record: spfRecord.slice(0, 300),
        detail: /-all\s*$/i.test(spfRecord) ? "SPF ends in -all." : "SPF exists; consider ending it with -all.",
      }
    : {
        ok: false,
        record: null,
        detail: "No SPF record. Add one for the mailbox's sending host before using sequences.",
      };

  const dmarcRecords = await txt(`_dmarc.${domain}`);
  const dmarcRecord =
    dmarcRecords.find((record) => /^v=DMARC1\b/i.test(record.trim())) ?? null;
  const policy = dmarcRecord?.match(/\bp=([a-z]+)/i)?.[1]?.toLowerCase() ?? null;
  const dmarc = dmarcRecord
    ? {
        ok: true,
        record: dmarcRecord.slice(0, 300),
        policy,
        detail:
          policy === "none"
            ? "DMARC is in monitor mode (p=none). Move to quarantine or reject after validating alignment."
            : `DMARC policy is ${policy}.`,
      }
    : {
        ok: false,
        record: null,
        policy: null,
        detail: "No DMARC record. Add _dmarc so receivers can authenticate this domain.",
      };

  const dkim = {
    ok: false,
    detail:
      "DKIM uses a provider-specific selector, so it cannot be verified here. Confirm signing is enabled at the mail provider and that the selector's TXT record resolves.",
  };

  return { domain, spf, dmarc, dkim, checkedAt };
}

function unsubscribeSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required to sign unsubscribe links.");
  return secret;
}

function unsubscribeSignature(payload: string): string {
  return crypto.createHmac("sha256", unsubscribeSecret()).update(payload).digest("base64url");
}

/** Signs a workspace + address pair so an unsubscribe link cannot target others. */
export function unsubscribeToken(workspaceId: string, email: string): string {
  const payload = Buffer.from(JSON.stringify({ w: workspaceId, e: normalizeEmailAddress(email) })).toString("base64url");
  return `${payload}.${unsubscribeSignature(payload)}`;
}

export function verifyUnsubscribeToken(token: string): { workspaceId: string; email: string } {
  const [payload, signature] = String(token ?? "").split(".");
  if (!payload || !signature) throw new HttpError(400, "That unsubscribe link is invalid.");
  const expected = unsubscribeSignature(payload);
  const supplied = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (supplied.length !== wanted.length || !crypto.timingSafeEqual(supplied, wanted)) {
    throw new HttpError(400, "That unsubscribe link is invalid.");
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      w?: string;
      e?: string;
    };
    if (!parsed.w || !parsed.e) throw new Error("missing");
    return { workspaceId: parsed.w, email: parsed.e };
  } catch {
    throw new HttpError(400, "That unsubscribe link is invalid.");
  }
}
