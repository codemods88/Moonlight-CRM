import http from "node:http";
import https from "node:https";
import net from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { HttpError } from "./http";

/**
 * Blocks customer-supplied webhook destinations that could reach the host's
 * private network. Addresses are checked on the literal, on every DNS answer,
 * and again on every redirect hop, so a public URL cannot bounce the request
 * into an internal service.
 *
 * The delivery request does not resolve the hostname again. The validated
 * address is pinned into the socket's `lookup` hook, so a DNS answer that
 * changes between validation and connection cannot retarget the request while
 * the original Host header and TLS SNI are preserved.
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

export type OutboundLookup = (hostname: string) => Promise<string[]>;
export type OutboundRequestInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

type ResolvedOutboundUrl = { url: URL; address: string };

async function defaultOutboundLookup(hostname: string): Promise<string[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

/**
 * Validates a destination and selects the exact address the request may use.
 * Every DNS answer is checked; the first allowed answer is then pinned to the
 * connection so the request cannot be redirected by a second resolution.
 */
async function resolveOutboundUrl(
  raw: string,
  options: { allowLoopback?: boolean; lookup?: OutboundLookup } = {},
): Promise<ResolvedOutboundUrl> {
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
    return { url, address: host };
  }

  let records: string[];
  try {
    records = await (options.lookup ?? defaultOutboundLookup)(host);
  } catch {
    throw new HttpError(400, "That webhook host could not be resolved.");
  }
  if (!records.length) throw new HttpError(400, "That webhook host could not be resolved.");
  if (records.some((record) => isBlockedOutboundAddress(record, allowLoopback))) {
    throw blockedDestination();
  }
  return { url, address: bareHost(records[0]) };
}

/**
 * Validates a customer destination before it is stored. A hostname is resolved
 * here so a name pointing at a private address is rejected too.
 */
export async function assertOutboundUrl(
  raw: string,
  options: { allowLoopback?: boolean } = {},
): Promise<URL> {
  return (await resolveOutboundUrl(raw, options)).url;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const DEFAULT_MAX_OUTBOUND_RESPONSE_BYTES = 64 * 1024;
const RESPONSE_TOO_LARGE = "Destination response exceeded the allowed size.";
const REDIRECT_BODY_HEADERS = new Set([
  "content-length",
  "content-type",
  "content-encoding",
  "transfer-encoding",
  "x-moonlight-signature",
  "x-moonlight-timestamp",
]);

/**
 * A 303 redirect changes the follow-up request to a bodyless GET. 301, 302,
 * 307 and 308 keep the original webhook POST and signed body.
 */
function redirectInit(status: number, init: OutboundRequestInit): OutboundRequestInit {
  if (status !== 303) return init;
  const headers = Object.fromEntries(
    Object.entries(init.headers ?? {}).filter(([name]) => !REDIRECT_BODY_HEADERS.has(name.toLowerCase())),
  );
  return { method: "GET", headers };
}

function responseHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else headers.set(name, value);
  }
  return headers;
}

/**
 * Sends one HTTP(S) request to the validated address. The original hostname is
 * retained for the Host header and TLS SNI, while `lookup` returns only the
 * already-validated address. `agent: false` prevents a pooled socket from
 * bypassing that per-request address choice.
 */
function requestPinned(
  url: URL,
  address: string,
  init: OutboundRequestInit,
  timeoutMs: number,
  maxResponseBytes: number,
  ca?: string | Buffer,
): Promise<Response> {
  const body = init.body === undefined ? null : Buffer.from(init.body);
  const headers = { ...init.headers };
  if (body && !headers["content-length"] && !headers["transfer-encoding"]) {
    headers["content-length"] = String(body.length);
  }
  const family = net.isIPv6(address) ? 6 : 4;
  const pinnedLookup = ((
    _hostname: string,
    options: { all?: boolean } | number,
    callback: (
      error: Error | null,
      value: string | { address: string; family: number }[],
      familyNumber?: number,
    ) => void,
  ) => {
    if (typeof options === "object" && options !== null && options.all) {
      callback(null, [{ address, family }]);
    } else {
      callback(null, address, family);
    }
  }) as unknown as LookupFunction;
  const transport = url.protocol === "https:" ? https : http;
  const requestOptions: https.RequestOptions = {
    protocol: url.protocol,
    hostname: bareHost(url.hostname),
    port: url.port || undefined,
    path: `${url.pathname}${url.search}`,
    method: init.method ?? "GET",
    headers,
    agent: false,
    lookup: pinnedLookup,
  };
  if (url.protocol === "https:" && ca) requestOptions.ca = ca;

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: http.ClientRequest | undefined;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      request?.destroy();
      reject(error);
    };
    request = transport.request(
      requestOptions,
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on("error", fail);
        if (settled) {
          response.destroy();
          return;
        }
        const declaredLength = Number(response.headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
          fail(new Error(RESPONSE_TOO_LARGE));
          return;
        }
        response.on("data", (chunk) => {
          if (settled) return;
          const buffer = Buffer.from(chunk);
          received += buffer.length;
          if (received > maxResponseBytes) {
            fail(new Error(RESPONSE_TOO_LARGE));
            return;
          }
          chunks.push(buffer);
        });
        response.on("end", () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          const status = response.statusCode ?? 502;
          const responseBody = NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks);
          resolve(
            new Response(responseBody, {
              status,
              statusText: response.statusMessage,
              headers: responseHeaders(response.headers),
            }),
          );
        });
      },
    );
    timer = setTimeout(() => fail(new Error("Destination request timed out.")), Math.max(1, timeoutMs));
    request.on("error", fail);
    if (body) request.write(body);
    request.end();
  });
}

/**
 * POSTs to a validated destination and follows redirects manually so every hop
 * is checked and pinned before the request is sent. 301/302/307/308 redirects
 * keep the POST body, while 303 becomes a bodyless GET as required by HTTP.
 */
export async function fetchWithSafeRedirects(
  url: string,
  init: OutboundRequestInit,
  options: {
    allowLoopback?: boolean;
    maxRedirects?: number;
    timeoutMs?: number;
    /** Maximum bytes buffered from a destination response. */
    maxResponseBytes?: number;
    lookup?: OutboundLookup;
    /** Optional CA bundle; production normally uses the system trust store. */
    ca?: string | Buffer;
  } = {},
): Promise<Response> {
  const allowLoopback = options.allowLoopback ?? loopbackDestinationsAllowed();
  const maxRedirects = options.maxRedirects ?? 3;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_OUTBOUND_RESPONSE_BYTES;
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  let current = await resolveOutboundUrl(url, { allowLoopback, lookup: options.lookup });
  let requestInit = init;

  for (let redirects = 0; ; redirects += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Destination request timed out.");
    const response = await requestPinned(
      current.url,
      current.address,
      requestInit,
      remaining,
      maxResponseBytes,
      options.ca,
    );
    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    if (redirects >= maxRedirects) throw new Error("Destination redirected too many times.");

    let next: URL;
    try {
      next = new URL(location, current.url);
    } catch {
      throw new Error("Destination returned an invalid redirect.");
    }
    if (current.url.protocol === "https:" && next.protocol === "http:") {
      throw new Error("Webhook redirects cannot downgrade from HTTPS to HTTP.");
    }
    requestInit = redirectInit(response.status, requestInit);
    current = await resolveOutboundUrl(next.toString(), {
      allowLoopback,
      lookup: options.lookup,
    });
  }
}
