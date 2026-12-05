import { HttpError } from "../lib/http";

export type SpamBaseAssessment = {
  score: number;
  status: "clean" | "suspicious";
};

export type SpamClassification = {
  score: number;
  status: "clean" | "suspicious" | "quarantined";
  detail: string | null;
  matchedBlock: string | null;
};

const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const DOMAIN_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const MAX_BLOCKLIST_ENTRIES = 200;

/**
 * Normalizes one operator-supplied block entry. Full addresses match one
 * sender; a bare domain (or @domain) matches every sender at that domain.
 */
export function normalizeBlockEntry(input: unknown): string {
  const raw = String(input ?? "").trim().toLowerCase();
  if (!raw || raw.includes("/") || raw.includes("\\") || raw.includes(" ")) {
    throw new HttpError(400, "Enter a sender email address or a domain, such as example.com.");
  }
  if (raw.startsWith("@")) {
    const domain = raw.slice(1);
    if (!DOMAIN_PATTERN.test(domain)) {
      throw new HttpError(400, "Enter a valid sender domain, such as example.com.");
    }
    return `@${domain}`;
  }
  if (raw.includes("@")) {
    if (!EMAIL_PATTERN.test(raw)) {
      throw new HttpError(400, "Enter a valid sender email address.");
    }
    return raw;
  }
  if (!DOMAIN_PATTERN.test(raw)) {
    throw new HttpError(400, "Enter a valid sender email address or domain.");
  }
  return `@${raw}`;
}

/**
 * Reads the mailbox's JSON blocklist without letting malformed legacy data
 * break inbound sync. Invalid entries are skipped rather than throwing.
 */
export function parseSpamBlocklist(value: string | null | undefined): string[] {
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: string[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (entries.length >= MAX_BLOCKLIST_ENTRIES) break;
    try {
      const entry = normalizeBlockEntry(item);
      if (seen.has(entry)) continue;
      seen.add(entry);
      entries.push(entry);
    } catch {
      // Keep the rest of an operator's list usable after one bad entry.
    }
  }
  return entries;
}

export function senderMatchesBlocklist(email: string, entries: string[]): string | null {
  const sender = String(email ?? "").trim().toLowerCase();
  if (!sender) return null;
  const domain = sender.includes("@") ? `@${sender.split("@").pop()}` : "";
  for (const entry of entries) {
    if (entry === sender) return entry;
    if (entry.startsWith("@") && entry === domain) return entry;
  }
  return null;
}

/**
 * Combines the deterministic content/auth score with the mailbox threshold and
 * blocklist. Blocked senders are always quarantined; authenticated mail below
 * the threshold stays visible. Nothing is deleted here.
 */
export function classifyInboundSpam(input: {
  base: SpamBaseAssessment;
  fromEmail: string;
  blocklist: string[];
  threshold: number;
}): SpamClassification {
  const score = Number.isFinite(input.base.score) ? Math.max(0, Math.trunc(input.base.score)) : 0;
  const threshold = Number.isFinite(input.threshold)
    ? Math.min(10, Math.max(1, Math.trunc(input.threshold)))
    : 6;
  const matchedBlock = senderMatchesBlocklist(input.fromEmail, input.blocklist);
  if (matchedBlock) {
    return {
      score,
      status: "quarantined",
      detail: `Blocked sender: ${matchedBlock}`,
      matchedBlock,
    };
  }
  if (score >= threshold) {
    return {
      score,
      status: "quarantined",
      detail: `Spam score ${score} reached the quarantine threshold of ${threshold}.`,
      matchedBlock: null,
    };
  }
  if (input.base.status === "suspicious" || score >= 3) {
    return {
      score,
      status: "suspicious",
      detail: `Spam score ${score} is below the quarantine threshold of ${threshold}.`,
      matchedBlock: null,
    };
  }
  return { score, status: "clean", detail: null, matchedBlock: null };
}
