import { acquireLease, releaseLease } from "../lib/lease";
import { logger } from "../lib/logger";
import { recoverUnpublishedEvents } from "./domainEvents";
import { errorMessage, registerJobHandler, runJobQueue } from "./jobs";
import { deliverWebhook, dispatchDomainEvent } from "./webhooks";

let installed = false;

/** Wires the first-party job handlers. Safe to call more than once. */
export function installAutomationHandlers(): void {
  if (installed) return;
  installed = true;
  registerJobHandler(
    "webhook.fanout",
    async (payload) => {
      const eventId = typeof payload.eventId === "string" ? payload.eventId : "";
      if (!eventId) throw new Error("A webhook fan-out job is missing its event id.");
      await dispatchDomainEvent(eventId);
    },
    { module: "automation.workflows" },
  );
  registerJobHandler(
    "webhook.deliver",
    async (payload, context) => {
      const deliveryId = typeof payload.deliveryId === "string" ? payload.deliveryId : "";
      if (!deliveryId) throw new Error("A webhook delivery job is missing its delivery id.");
      await deliverWebhook(deliveryId, context);
    },
    { module: "automation.workflows" },
  );
}

/**
 * Runs the durable automation queue. A lease keeps replicas from polling at the
 * same moment; individual jobs are still claimed atomically, so a missed lease
 * can never run an attempt twice.
 */
export function startAutomationScheduler() {
  installAutomationHandlers();
  if (process.env.AUTOMATION_SCHEDULER === "off") return () => undefined;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const lease = "automation-jobs";
    try {
      if (!(await acquireLease(lease, 120_000))) return;
      await recoverUnpublishedEvents();
      await runJobQueue();
    } catch (error) {
      logger.error("automation.scheduler_failed", { error: errorMessage(error) });
    } finally {
      await releaseLease(lease);
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 30_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
