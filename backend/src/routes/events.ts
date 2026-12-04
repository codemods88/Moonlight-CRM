import { Hono } from "hono";
import { handleRouteError, requireWorkspace } from "../lib/http";
import { subscribeWorkspace } from "../lib/events";

const events = new Hono();

events.get("/events", async (c) => {
  try {
    const { workspaceId, user } = await requireWorkspace(c);
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    let unsubscribe: (() => void) | undefined;
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (chunk: string) => {
          if (closed) return;
          controller.enqueue(encoder.encode(chunk));
        };
        const send = (event: string, data: unknown) => {
          write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        send("ready", { workspaceId });
        timer = setInterval(() => write(`: heartbeat ${Date.now()}\n\n`), 25_000);
        unsubscribe = subscribeWorkspace(
          workspaceId,
          send,
          () => {
            closed = true;
            controller.close();
          },
          { userId: user.id, role: user.role },
        );
        (c.req.raw.signal as unknown as { addEventListener: (name: string, cb: () => void) => void }).addEventListener("abort", () => {
          closed = true;
          unsubscribe?.();
          if (timer) clearInterval(timer);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        });
      },
      cancel() {
        closed = true;
        unsubscribe?.();
        if (timer) clearInterval(timer);
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, private",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default events;
