import crypto from "node:crypto";
import type { DomainEvent, WebhookDelivery, WebhookEndpoint } from "@prisma/client";
import { prismaUnscoped } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { decryptWorkspaceSecret, encryptWorkspaceSecret } from "../lib/workspaceSecretsCrypto";
import { assertOutboundUrl, fetchWithSafeRedirects } from "../lib/outboundUrl";
import { logger } from "../lib/logger";
import {
  DOMAIN_EVENT_TYPES,
  domainEventLabel,
  isDomainEventType,
  type DomainEventType,
} from "./domainEvents";
import { enqueueJob, errorMessage, type JobHandlerContext } from "./jobs";

export const WEBHOOK_KINDS = ["webhook", "slack", "teams"] as const;
export type WebhookKind = (typeof WEBHOOK_KINDS)[number];
export const WEBHOOK_TIMEOUT_MS = 10_000;
const SECRET_PREFIX = "whsec_";

export function isWebhookKind(value: unknown): value is WebhookKind {
  return typeof value === "string" && (WEBHOOK_KINDS as readonly string[]).includes(value);
}

export function generateWebhookSecret(): string {
  return `${SECRET_PREFIX}${crypto.randomBytes(24).toString("base64url")}`;
}

/**
 * `sha256=<hex>` over `<timestamp>.<raw body>`. Binding the timestamp makes a
 * captured payload expire, so a replayed request cannot be accepted later.
 */
export function signWebhookPayload(
  secret: string,
  timestamp: number | string,
  body: string,
): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function parseEndpointEventTypes(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return ["*"];
    const list = parsed.filter((item): item is string => typeof item === "string");
    return list.length ? list : ["*"];
  } catch {
    return ["*"];
  }
}

export function normalizeEventTypes(value: unknown): DomainEventType[] | ["*"] {
  if (value === undefined || value === null) return ["*"];
  if (!Array.isArray(value)) throw new HttpError(400, "Choose which events to send.");
  const list = [...new Set(value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
  if (!list.length) throw new HttpError(400, "Choose at least one event, or subscribe to all events.");
  if (list.includes("*") || list.length === DOMAIN_EVENT_TYPES.length) return ["*"];
  const unknown = list.filter((type) => !isDomainEventType(type));
  if (unknown.length) throw new HttpError(400, `Unknown event type: ${unknown[0]}.`);
  return list as DomainEventType[];
}

function endpointHost(endpoint: Pick<WebhookEndpoint, "urlCiphertext">): string {
  try {
    return new URL(decryptWorkspaceSecret(endpoint.urlCiphertext)).host;
  } catch {
    return "unavailable";
  }
}

export type WebhookEndpointView = {
  id: string;
  name: string;
  kind: WebhookKind;
  host: string;
  eventTypes: string[];
  enabled: boolean;
  hasSecret: boolean;
  lastDeliveryAt: Date | null;
  createdAt: Date;
};

function endpointView(endpoint: WebhookEndpoint): WebhookEndpointView {
  return {
    id: endpoint.id,
    name: endpoint.name,
    kind: isWebhookKind(endpoint.kind) ? endpoint.kind : "webhook",
    host: endpointHost(endpoint),
    eventTypes: parseEndpointEventTypes(endpoint.eventTypes),
    enabled: endpoint.enabled,
    hasSecret: Boolean(endpoint.secretCiphertext),
    lastDeliveryAt: endpoint.lastDeliveryAt,
    createdAt: endpoint.createdAt,
  };
}

export async function listWebhookEndpoints(workspaceId: string): Promise<WebhookEndpointView[]> {
  const rows = await prismaUnscoped.webhookEndpoint.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(endpointView);
}

export async function createWebhookEndpoint(options: {
  workspaceId: string;
  actorId: string;
  name: string;
  kind: WebhookKind;
  url: string;
  eventTypes?: unknown;
}): Promise<{ endpoint: WebhookEndpointView; secret: string | null }> {
  const url = await assertOutboundUrl(options.url);
  const eventTypes = normalizeEventTypes(options.eventTypes);
  const secret = options.kind === "webhook" ? generateWebhookSecret() : null;
  const row = await prismaUnscoped.webhookEndpoint.create({
    data: {
      workspaceId: options.workspaceId,
      name: options.name,
      kind: options.kind,
      urlCiphertext: encryptWorkspaceSecret(url.toString()),
      secretCiphertext: secret ? encryptWorkspaceSecret(secret) : null,
      eventTypes: JSON.stringify(eventTypes),
      createdById: options.actorId,
    },
  });
  return { endpoint: endpointView(row), secret };
}

export async function updateWebhookEndpoint(
  workspaceId: string,
  id: string,
  patch: { name?: string; url?: string; eventTypes?: unknown; enabled?: boolean },
): Promise<WebhookEndpointView | null> {
  const existing = await prismaUnscoped.webhookEndpoint.findFirst({ where: { id, workspaceId } });
  if (!existing) return null;
  const data: Record<string, unknown> = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.url !== undefined) {
    data.urlCiphertext = encryptWorkspaceSecret((await assertOutboundUrl(patch.url)).toString());
  }
  if (patch.eventTypes !== undefined) data.eventTypes = JSON.stringify(normalizeEventTypes(patch.eventTypes));
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") throw new HttpError(400, "Enabled must be true or false.");
    data.enabled = patch.enabled;
  }
  const row = await prismaUnscoped.webhookEndpoint.update({ where: { id: existing.id }, data });
  return endpointView(row);
}

export async function deleteWebhookEndpoint(workspaceId: string, id: string): Promise<boolean> {
  const result = await prismaUnscoped.webhookEndpoint.deleteMany({ where: { id, workspaceId } });
  return result.count === 1;
}

export async function rotateWebhookSecret(
  workspaceId: string,
  id: string,
): Promise<{ secret: string } | null> {
  const existing = await prismaUnscoped.webhookEndpoint.findFirst({ where: { id, workspaceId } });
  if (!existing) return null;
  if (existing.kind !== "webhook") {
    throw new HttpError(400, "Only signed webhook destinations use a signing secret.");
  }
  const secret = generateWebhookSecret();
  await prismaUnscoped.webhookEndpoint.update({
    where: { id: existing.id },
    data: { secretCiphertext: encryptWorkspaceSecret(secret) },
  });
  return { secret };
}

export type WebhookDeliveryView = {
  id: string;
  endpointId: string;
  endpointName: string | null;
  eventId: string | null;
  eventType: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  responseBody: string | null;
  lastError: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
};

function deliveryView(
  row: WebhookDelivery & { endpoint?: { name: string } | null },
): WebhookDeliveryView {
  return {
    id: row.id,
    endpointId: row.endpointId,
    endpointName: row.endpoint?.name ?? null,
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status,
    attempts: row.attempts,
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    lastError: row.lastError,
    deliveredAt: row.deliveredAt,
    createdAt: row.createdAt,
  };
}

export async function listWebhookDeliveries(
  workspaceId: string,
  options: { endpointId?: string; status?: string; take?: number } = {},
): Promise<WebhookDeliveryView[]> {
  const take = Math.max(1, Math.min(options.take ?? 25, 100));
  const rows = await prismaUnscoped.webhookDelivery.findMany({
    where: {
      workspaceId,
      ...(options.endpointId ? { endpointId: options.endpointId } : {}),
      ...(options.status ? { status: options.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    take,
    include: { endpoint: { select: { name: true } } },
  });
  return rows.map(deliveryView);
}

function eventEnvelope(event: DomainEvent) {
  return {
    id: event.id,
    type: event.type,
    workspaceId: event.workspaceId,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    occurredAt: event.occurredAt.toISOString(),
    data: parseJsonObject(event.payload),
  };
}

function eventText(event: Pick<DomainEvent, "type" | "aggregateType" | "aggregateId" | "payload">): string {
  const label = domainEventLabel(event.type);
  const data = parseJsonObject(event.payload);
  const name = typeof data.name === "string" ? data.name : null;
  const subject = name ?? `${event.aggregateType} ${event.aggregateId}`;
  return `${label}: ${subject}`;
}

/** Each destination kind gets the payload shape that provider expects. */
function buildDeliveryPayload(kind: WebhookKind, event: DomainEvent): string {
  const envelope = eventEnvelope(event);
  const summary = eventText(event);
  if (kind === "slack") {
    return JSON.stringify({
      text: `*${domainEventLabel(event.type)}*\n${summary}\n\`${event.type}\` · ${event.aggregateType} ${event.aggregateId}`,
      unfurl_links: false,
    });
  }
  if (kind === "teams") {
    return JSON.stringify({
      "@type": "MessageCard",
      "@context": "http://schema.org/extensions",
      themeColor: "FF7A59",
      summary,
      title: domainEventLabel(event.type),
      text: `${summary}\n\n\`${event.type}\` · ${event.aggregateType} ${event.aggregateId}`,
      potentialAction: [],
    });
  }
  return JSON.stringify(envelope);
}

function testPayload(kind: WebhookKind): string {
  if (kind === "slack") {
    return JSON.stringify({ text: "*Moonlight CRM* test event\nYour Slack destination is connected." });
  }
  if (kind === "teams") {
    return JSON.stringify({
      "@type": "MessageCard",
      "@context": "http://schema.org/extensions",
      themeColor: "FF7A59",
      summary: "Moonlight CRM test event",
      title: "Moonlight CRM test event",
      text: "Your Microsoft Teams destination is connected.",
    });
  }
  return JSON.stringify({
    id: `test_${crypto.randomUUID()}`,
    type: "ping",
    workspaceId: "test",
    aggregateType: "workspace",
    aggregateId: "test",
    occurredAt: new Date().toISOString(),
    data: { message: "Your Moonlight CRM webhook destination is connected." },
  });
}

/**
 * Creates one delivery per matching endpoint and enqueues its job. The unique
 * (endpointId, eventId) index makes fan-out idempotent when the job is retried
 * or a second worker processes the same event.
 */
export async function dispatchDomainEvent(eventId: string): Promise<void> {
  const event = await prismaUnscoped.domainEvent.findUnique({ where: { id: eventId } });
  if (!event) return;
  const endpoints = await prismaUnscoped.webhookEndpoint.findMany({
    where: { workspaceId: event.workspaceId, enabled: true },
  });
  for (const endpoint of endpoints) {
    const subscribed = parseEndpointEventTypes(endpoint.eventTypes);
    if (!subscribed.includes("*") && !subscribed.includes(event.type)) continue;
    const kind: WebhookKind = isWebhookKind(endpoint.kind) ? endpoint.kind : "webhook";
    // Upsert on the unique (endpoint, event) pair, so a retried fan-out can
    // never duplicate a delivery and a real database error is not swallowed.
    const delivery = await prismaUnscoped.webhookDelivery.upsert({
      where: { endpointId_eventId: { endpointId: endpoint.id, eventId: event.id } },
      create: {
        workspaceId: event.workspaceId,
        endpointId: endpoint.id,
        eventId: event.id,
        eventType: event.type,
        payload: buildDeliveryPayload(kind, event),
      },
      update: {},
      select: { id: true },
    });
    await enqueueJob({
      workspaceId: event.workspaceId,
      type: "webhook.deliver",
      payload: { deliveryId: delivery.id },
      idempotencyKey: `delivery:${delivery.id}`,
      maxAttempts: 5,
    });
  }
  await prismaUnscoped.domainEvent.updateMany({
    where: { id: event.id, publishedAt: null },
    data: { publishedAt: new Date() },
  });
}

/**
 * Delivers one stored payload. The stored body is sent even on retry, so the
 * receiver sees exactly the event it was subscribed to and the signature
 * matches the bytes on the wire. A non-2xx response throws so the job layer
 * schedules the next attempt.
 */
export async function deliverWebhook(
  deliveryId: string,
  context: Pick<JobHandlerContext, "attempt" | "maxAttempts"> = { attempt: 1, maxAttempts: 1 },
): Promise<void> {
  const delivery = await prismaUnscoped.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { endpoint: true },
  });
  if (!delivery) throw new Error("That webhook delivery no longer exists.");
  if (delivery.status === "succeeded") return;
  const endpoint = delivery.endpoint;
  if (!endpoint) throw new Error("That webhook destination no longer exists.");
  if (!endpoint.enabled) {
    await prismaUnscoped.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: "dead", lastError: "Destination is disabled." },
    });
    return;
  }

  const kind: WebhookKind = isWebhookKind(endpoint.kind) ? endpoint.kind : "webhook";
  const body = delivery.payload;

  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let failure: string | null = null;
  try {
    // Decrypting the URL and signing secret happens inside the try block so a
    // key problem is recorded on the delivery, not left as a pending row when
    // the job later dead-letters.
    const timestamp = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Moonlight-CRM-Webhooks/1.0",
      "X-Moonlight-Event": delivery.eventType,
      "X-Moonlight-Delivery": delivery.id,
      "X-Moonlight-Timestamp": String(timestamp),
    };
    if (kind === "webhook" && endpoint.secretCiphertext) {
      headers["X-Moonlight-Signature"] = signWebhookPayload(
        decryptWorkspaceSecret(endpoint.secretCiphertext),
        timestamp,
        body,
      );
    }
    const url = decryptWorkspaceSecret(endpoint.urlCiphertext);
    const response = await fetchWithSafeRedirects(
      url,
      { method: "POST", headers, body },
      { timeoutMs: WEBHOOK_TIMEOUT_MS },
    );
    responseStatus = response.status;
    responseBody = (await response.text().catch(() => "")).slice(0, 500);
    if (!response.ok) failure = `Destination responded ${response.status}.`;
  } catch (error) {
    failure = errorMessage(error);
  }

  const attempts = delivery.attempts + 1;
  if (!failure) {
    await prismaUnscoped.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "succeeded",
        attempts,
        responseStatus,
        responseBody,
        lastError: null,
        deliveredAt: new Date(),
      },
    });
    await prismaUnscoped.webhookEndpoint.update({
      where: { id: endpoint.id },
      data: { lastDeliveryAt: new Date() },
    });
    return;
  }

  const exhausted = context.attempt >= context.maxAttempts;
  await prismaUnscoped.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: exhausted ? "dead" : "failed",
      attempts,
      responseStatus,
      responseBody,
      lastError: failure.slice(0, 500),
    },
  });
  logger.warn("automation.webhook_failed", {
    deliveryId: delivery.id,
    endpointId: endpoint.id,
    attempt: context.attempt,
    exhausted,
    error: failure,
  });
  throw new Error(failure);
}

export async function sendTestWebhook(
  workspaceId: string,
  endpointId: string,
): Promise<{ delivered: boolean; status: string; responseStatus: number | null; error: string | null }> {
  const endpoint = await prismaUnscoped.webhookEndpoint.findFirst({
    where: { id: endpointId, workspaceId },
  });
  if (!endpoint) throw new HttpError(404, "That webhook destination could not be found.");
  const kind: WebhookKind = isWebhookKind(endpoint.kind) ? endpoint.kind : "webhook";
  const delivery = await prismaUnscoped.webhookDelivery.create({
    data: {
      workspaceId,
      endpointId: endpoint.id,
      eventId: null,
      eventType: "ping",
      payload: testPayload(kind),
    },
    select: { id: true },
  });
  try {
    // A test is a single attempt, but it is reported as failed rather than dead
    // so the UI does not confuse it with an exhausted production delivery.
    await deliverWebhook(delivery.id, { attempt: 1, maxAttempts: 2 });
  } catch {
    // The stored delivery row carries the failure for the UI.
  }
  const row = await prismaUnscoped.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
  return {
    delivered: row.status === "succeeded",
    status: row.status,
    responseStatus: row.responseStatus,
    error: row.lastError,
  };
}

export async function retryWebhookDelivery(
  workspaceId: string,
  deliveryId: string,
): Promise<WebhookDeliveryView | null> {
  const delivery = await prismaUnscoped.webhookDelivery.findFirst({
    where: { id: deliveryId, workspaceId },
  });
  if (!delivery) return null;
  if (delivery.status === "succeeded") {
    throw new HttpError(400, "That delivery already succeeded.");
  }
  if (delivery.status === "pending") {
    // A second click while the first retry is queued would allow two jobs to
    // POST the same payload concurrently.
    throw new HttpError(409, "That delivery is already queued.");
  }
  await prismaUnscoped.webhookDelivery.update({
    where: { id: delivery.id },
    data: { status: "pending", lastError: null },
  });
  try {
    await enqueueJob({
      workspaceId,
      type: "webhook.deliver",
      payload: { deliveryId: delivery.id },
      // A manual retry is a new job, even when an earlier attempt used the same id.
      idempotencyKey: `delivery:${delivery.id}:retry:${crypto.randomUUID()}`,
      maxAttempts: 5,
    });
  } catch (error) {
    // Do not leave the row queued with no job behind it.
    await prismaUnscoped.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: delivery.status, lastError: delivery.lastError },
    });
    throw error;
  }
  const updated = await prismaUnscoped.webhookDelivery.findUniqueOrThrow({
    where: { id: delivery.id },
    include: { endpoint: { select: { name: true } } },
  });
  return deliveryView(updated);
}
