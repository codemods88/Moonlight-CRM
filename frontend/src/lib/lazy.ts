import { lazy, type ComponentType } from "react";

const RELOAD_KEY = "moonlight.chunk-reload";

/**
 * Lazy route loader with three attempts, one second apart. If a chunk still
 * fails, the app reloads once (guarded by sessionStorage) to recover from a
 * stale deployment.
 */
export function lazyWithRetry<T extends ComponentType<unknown>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const module = await factory();
        sessionStorage.removeItem(RELOAD_KEY);
        return module;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    if (!sessionStorage.getItem(RELOAD_KEY)) {
      sessionStorage.setItem(RELOAD_KEY, "1");
      window.location.reload();
    }
    throw lastError;
  });
}
