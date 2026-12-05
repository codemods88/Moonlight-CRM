import { prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import type { MailboxConnection } from "../lib/mailClient";

const DEFAULT_DEBOUNCE_MS = 750;
const DEFAULT_SESSION_MS = 9 * 60_000;
const DEFAULT_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;

type IdleEvents = "exists" | "error" | "close";
type Listener = (...args: unknown[]) => void;

/** Minimal event/IMAP surface so tests can supply an EventEmitter fake. */
export type IdleConnection = {
  connect(): Promise<unknown>;
  mailboxOpen(path: string): Promise<unknown>;
  idle(options?: { whenFree?: boolean }): Promise<unknown>;
  logout(): Promise<unknown>;
  on(event: IdleEvents, listener: Listener): unknown;
  removeListener?(event: IdleEvents, listener: Listener): unknown;
};

/** A small abort signal that does not depend on the DOM type library. */
export type IdleSignal = {
  readonly aborted: boolean;
  subscribe: (listener: () => void) => () => void;
};

export function createIdleSignal(): { signal: IdleSignal; abort: () => void } {
  let aborted = false;
  const listeners = new Set<() => void>();
  return {
    signal: {
      get aborted() {
        return aborted;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    abort() {
      if (aborted) return;
      aborted = true;
      for (const listener of listeners) listener();
      listeners.clear();
    },
  };
}

export type IdleSessionOptions = {
  folder: string;
  onExists: () => void | Promise<void>;
  maxSessionMs?: number;
  debounceMs?: number;
  signal?: IdleSignal;
  onError?: (error: unknown) => void;
};

function wait(ms: number, signal?: IdleSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }
    unsubscribe = signal?.subscribe(finish) ?? (() => undefined);
  });
}

/**
 * Runs one explicit IDLE session. Events arrive while the server holds the
 * connection in IDLE; sync runs on a separate connection so the watcher keeps
 * receiving new-mail notifications. The session ends on abort, a closed
 * connection, or the maximum lifetime and always logs out.
 */
export async function runIdleSession(
  connection: IdleConnection,
  options: IdleSessionOptions,
): Promise<void> {
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  const maxSessionMs = Math.max(1_000, options.maxSessionMs ?? DEFAULT_SESSION_MS);
  let stopped = false;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let expiry: ReturnType<typeof setTimeout> | null = null;
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const onExists = () => {
    if (stopped) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      if (stopped) return;
      Promise.resolve(options.onExists()).catch((error) => options.onError?.(error));
    }, debounceMs);
  };
  const onError = (error: unknown) => {
    if (!stopped) options.onError?.(error);
    stop();
  };
  const onClose = () => stop();
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (debounce) clearTimeout(debounce);
    if (expiry) clearTimeout(expiry);
    debounce = null;
    expiry = null;
    unsubscribeSignal();
    connection.removeListener?.("exists", onExists);
    connection.removeListener?.("error", onError);
    connection.removeListener?.("close", onClose);
    resolveDone();
  };

  const unsubscribeSignal = options.signal?.subscribe(stop) ?? (() => undefined);
  if (options.signal?.aborted) stop();

  try {
    if (stopped) return;
    await connection.connect();
    if (!stopped) await connection.mailboxOpen(options.folder);
    if (stopped) return;

    connection.on("exists", onExists);
    connection.on("error", onError);
    connection.on("close", onClose);
    expiry = setTimeout(stop, maxSessionMs);

    // idle() does not resolve until the server leaves IDLE. Any command would
    // end it, so this loop only restarts IDLE after an interval ends.
    void (async () => {
      while (!stopped) {
        try {
          const result = await connection.idle({ whenFree: true });
          if (result === false && !stopped) throw new Error("The mail server rejected IMAP IDLE.");
        } catch (error) {
          onError(error);
          return;
        }
        if (!stopped) await wait(50, options.signal);
      }
    })();

    await done;
  } catch (error) {
    onError(error);
  } finally {
    stop();
    await connection.logout().catch(() => undefined);
  }
}

type WatchableMailbox = Pick<MailboxConnection, "id" | "workspaceId" | "folder"> &
  Partial<Pick<MailboxConnection, "imapHost">> & { enabled?: boolean; syncEnabled?: boolean };

export type IdleWatcherOptions = {
  loadMailbox?: (mailboxId: string) => Promise<WatchableMailbox | null>;
  connect?: (mailbox: WatchableMailbox) => Promise<IdleConnection>;
  onNewMail?: (mailbox: WatchableMailbox) => Promise<void>;
  onError?: (mailboxId: string, error: unknown) => void;
  maxSessionMs?: number;
  debounceMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
};

type Watcher = { stop: () => void; done: Promise<void> };

const watchers = new Map<string, Watcher>();

async function defaultLoadMailbox(mailboxId: string): Promise<WatchableMailbox | null> {
  return prismaUnscoped.mailbox.findUnique({
    where: { id: mailboxId },
    select: {
      id: true,
      workspaceId: true,
      folder: true,
      imapHost: true,
      imapPort: true,
      imapSecure: true,
      enabled: true,
      syncEnabled: true,
    },
  }) as Promise<WatchableMailbox | null>;
}

async function defaultConnect(mailbox: WatchableMailbox): Promise<IdleConnection> {
  const { assertSafeMailHost } = await import("../lib/mailboxValidation");
  const { imapClient } = await import("../lib/mailClient");
  await assertSafeMailHost(mailbox.imapHost ?? "");
  return (await imapClient(mailbox as MailboxConnection, { disableAutoIdle: true })) as IdleConnection;
}

async function defaultOnNewMail(mailbox: WatchableMailbox): Promise<void> {
  const { syncMailbox } = await import("./mailboxSync");
  await runWithWorkspace(mailbox.workspaceId, () => syncMailbox(mailbox.id));
}

/**
 * Keeps one mail server connection in IDLE, reconnecting with bounded
 * exponential backoff. The watcher only signals; the sync path does the work.
 */
export function watchMailboxIdle(
  mailboxId: string,
  options: IdleWatcherOptions = {},
): { stop: () => void; done: Promise<void> } {
  const controller = createIdleSignal();
  const loadMailbox = options.loadMailbox ?? defaultLoadMailbox;
  const connect = options.connect ?? defaultConnect;
  const onNewMail = options.onNewMail ?? defaultOnNewMail;
  const onError = options.onError ?? ((id: string, error: unknown) => {
    console.error(
      "[mailbox-idle]",
      id,
      error instanceof Error ? error.message.slice(0, 500) : error,
    );
  });
  const baseBackoff = Math.max(1_000, options.baseBackoffMs ?? DEFAULT_BACKOFF_MS);
  const maxBackoff = Math.max(baseBackoff, options.maxBackoffMs ?? MAX_BACKOFF_MS);

  const done = (async () => {
    let backoff = baseBackoff;
    while (!controller.signal.aborted) {
      try {
        const mailbox = await loadMailbox(mailboxId);
        if (!mailbox || mailbox.enabled === false || mailbox.syncEnabled === false) return;
        const connection = await connect(mailbox);
        await runIdleSession(connection, {
          folder: mailbox.folder || "INBOX",
          onExists: () => onNewMail(mailbox),
          maxSessionMs: options.maxSessionMs,
          debounceMs: options.debounceMs,
          signal: controller.signal,
          onError: (error) => onError(mailboxId, error),
        });
        backoff = baseBackoff;
      } catch (error) {
        if (controller.signal.aborted) return;
        onError(mailboxId, error);
        await wait(backoff, controller.signal);
        backoff = Math.min(maxBackoff, backoff * 2);
      }
    }
  })();

  return {
    stop: () => controller.abort(),
    done,
  };
}

/**
 * Starts watchers for newly enabled mailboxes and stops ones that disappeared
 * or were disabled. Returns how many are currently watched.
 */
export function reconcileIdleWatchers(
  mailboxes: WatchableMailbox[],
  options: IdleWatcherOptions = {},
): number {
  if (process.env.MAILBOX_IDLE === "off") {
    stopAllIdleWatchers();
    return 0;
  }
  const active = new Map(
    mailboxes
      .filter((mailbox) => mailbox.enabled !== false && mailbox.syncEnabled !== false)
      .map((mailbox) => [mailbox.id, mailbox]),
  );
  for (const [id, watcher] of watchers) {
    if (!active.has(id)) {
      watcher.stop();
      watchers.delete(id);
    }
  }
  for (const id of active.keys()) {
    if (!watchers.has(id)) {
      const watcher = watchMailboxIdle(id, options);
      void watcher.done.catch(() => undefined);
      watchers.set(id, watcher);
    }
  }
  return watchers.size;
}

export function stopAllIdleWatchers(): void {
  for (const watcher of watchers.values()) watcher.stop();
  watchers.clear();
}
