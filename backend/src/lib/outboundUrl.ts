import net from "node:net";
import { lookup } from "node:dns/promises";
import { HttpError } from "./http";

/**
 * Blocks customer-supplied webhook destinations that could reach the host's
 * private network. Addresses are checked on the literal, on every DNS answer,
 * and again on every redirect hop, so a public URL cannot bounce the request
 * into an internal service.
 */

const BLOCKED_IPV4: Array<[address: string, prefix: number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved
];

const BLOCKED_IPV6: Array<[address: string, prefix: number]> = [
  ["::", 128], // unspecified
  ["::", 96], // IPv4-compatible (deprecated) low addresses
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
];

const blockList = new net.BlockList();
for (const [address, prefix] of BLOCKED_IPV4) blockList.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of BLOCKED_IPV6) blockList.addSubnet(address, prefix, "ipv6");

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "instance-data",
]);

/** Loopback is only reachable in tests, where the fixture receiver runs on 127.0.0.1. */
export function loopbackDestinationsAllowed(): boolean {
  return process.env.NODE_ENV === "test" || process.env.ALLOW_LOOPBACK_WEBHOOKS === "1";
}

function bareHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function mappedIpv4(address: string): string | null {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (dotted) return dotted[1];
  // The URL parser can serialise an IPv4-mapped address in hex (::ffff:7f00:1).
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (!hex) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function isLoopbackAddress(address: string): boolean {
  const bare = bareHost(address);
  if (net.isIPv4(bare)) return Number(bare.split(".")[0]) === 127;
  if (net.isIPv6(bare)) return bare === "::1" || mappedIpv4(bare)?.startsWith("127.") === true;
  return false;
}

/** True when an IP literal is private, loopback (unless allowed), link-local or reserved. */
export function isBlockedOutboundAddress(
  address: string,
  allowLoopback = loopbackDestinationsAllowed(),
): boolean {
  const bare = bareHost(address);
  const mapped = mappedIpv4(bare);
  if (mapped) return isBlockedOutboundAddress(mapped, allowLoopback);
  if (isLoopbackAddress(bare)) return !allowLoopback;
  if (net.isIPv4(bare)) return blockList.check(bare, "ipv4");
  if (net.isIPv6(bare)) return blockList.check(bare, "ipv6");
  // Not an IP address: callers must resolve it first.
  return true;
}

function blockedDestination(): HttpError {
  return new HttpError(
    400,
    "That destination is private, loopback or reserved and is not allowed.",
  );
}

function isBlockedHostname(hostname: string): boolean {
  const bare = bareHost(hostname);
  return (
    BLOCKED_HOSTNAMES.has(bare) ||
    bare.endsWith(".localhost") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".local")
  );
}

/**
 * Validates a customer destination before it is stored or requested. A hostname
 * is resolved here so a name pointing at a private address is rejected too.
 */
export async function assertOutboundUrl(
  raw: string,
  options: { allowLoopback?: boolean } = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "Enter a valid webhook URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new HttpError(400, "Webhook URLs must use http or https.");
  }
  if (url.username || url.password) {
    throw new HttpError(400, "Webhook URLs cannot contain credentials.");
  }

  const allowLoopback = options.allowLoopback ?? loopbackDestinationsAllowed();
  const host = bareHost(url.hostname);
  if (isBlockedHostname(host)) throw blockedDestination();
  if (net.isIP(host)) {
    if (isBlockedOutboundAddress(host, allowLoopback)) throw blockedDestination();
    return url;
  }

  let records: { address: string; family: number }[];
  try {
    records = (await lookup(host, { all: true, verbatim: true })) as unknown as {
      address: string;
      family: number;
    }[];
  } catch {
    throw new HttpError(400, "That webhook host could not be resolved.");
  }
  if (!records.length) throw new HttpError(400, "That webhook host could not be resolved.");
  if (records.some((record) => isBlockedOutboundAddress(record.address, allowLoopback))) {
    throw blockedDestination();
  }
  return url;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * POSTs to a validated destination and follows redirects manually so every hop
 * is checked before the request is sent. Redirects keep the POST body, which is
 * what webhook receivers expect from a moved endpoint.
 */
export async function fetchWithSafeRedirects(
  url: string,
  init: RequestInit,
  options: { allowLoopback?: boolean; maxRedirects?: number; timeoutMs?: number } = {},
): Promise<Response> {
  const allowLoopback = options.allowLoopback ?? loopbackDestinationsAllowed();
  const maxRedirects = options.maxRedirects ?? 3;
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  let current = await assertOutboundUrl(url, { allowLoopback });

  for (let redirects = 0; ; redirects += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Destination request timed out.");
    const response = await fetch(current, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(remaining),
    });
    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    if (redirects >= maxRedirects) throw new Error("Destination redirected too many times.");

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error("Destination returned an invalid redirect.");
    }
    current = await assertOutboundUrl(next.toString(), { allowLoopback });
  }
}
