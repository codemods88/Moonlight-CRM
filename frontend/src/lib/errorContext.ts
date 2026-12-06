export type ClientErrorCode =
  | "CLIENT_RENDER_ERROR"
  | "CLIENT_UNHANDLED_ERROR"
  | "CLIENT_UNHANDLED_REJECTION";

export type ClientErrorContext = {
  reference: string;
  code: ClientErrorCode;
  timestamp: string;
  route: string;
  message: string;
  name: string;
  stack?: string;
  componentStack?: string;
  source?: string;
  userAgent: string;
};

const STORAGE_KEY = "moonlight:error-context";
const MAX_CONTEXTS = 20;
const MAX_TEXT = 20_000;
let captureInstalled = false;

function clip(value: string, max = MAX_TEXT): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function describeError(error: unknown): { name: string; message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: clip(error.message || "No error message was provided."),
      stack: error.stack ? clip(error.stack) : undefined,
    };
  }
  if (typeof error === "string") {
    return { name: "Error", message: clip(error) };
  }
  return { name: "Error", message: "No error details were available." };
}

function newReference(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  let random = "";
  try {
    random = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  } catch {
    random = Math.random().toString(36).slice(2, 10);
  }
  return `MOON-${date}-${random.toUpperCase()}`;
}

function safeRoute(): string {
  try {
    // Query strings can hold reset/invite/portal tokens. Keep the path only so
    // an error report can never persist a credential into another account.
    return window.location.pathname;
  } catch {
    return "unknown";
  }
}

export function readClientErrors(): ClientErrorContext[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is ClientErrorContext =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof (entry as ClientErrorContext).reference === "string" &&
          typeof (entry as ClientErrorContext).code === "string",
      )
      .slice(0, MAX_CONTEXTS);
  } catch {
    return [];
  }
}

export function clearClientErrors(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Keeps the last 20 browser-side failures. This is intentionally local-only:
 * error text can contain customer data, so it must not be uploaded automatically.
 * A user can copy a single report into a support ticket instead.
 */
export function recordClientError(input: {
  code: ClientErrorCode;
  error: unknown;
  componentStack?: string;
  source?: string;
}): ClientErrorContext {
  const described = describeError(input.error);
  const context: ClientErrorContext = {
    reference: newReference(),
    code: input.code,
    timestamp: new Date().toISOString(),
    route: safeRoute(),
    message: described.message,
    name: described.name,
    stack: described.stack,
    componentStack: input.componentStack ? clip(input.componentStack) : undefined,
    source: input.source,
    userAgent: typeof navigator === "undefined" ? "unknown" : navigator.userAgent,
  };
  try {
    const existing = readClientErrors();
    localStorage.setItem(STORAGE_KEY, JSON.stringify([context, ...existing].slice(0, MAX_CONTEXTS)));
  } catch {
    /* private mode or a full quota must not replace the error screen */
  }
  return context;
}

export function formatClientErrorContext(context: ClientErrorContext): string {
  return [
    "Moonlight CRM diagnostic report",
    `Reference: ${context.reference}`,
    `Code: ${context.code}`,
    `Time (UTC): ${context.timestamp}`,
    `Route: ${context.route}`,
    `Error: ${context.name}: ${context.message}`,
    `User agent: ${context.userAgent}`,
    context.source ? `Source: ${context.source}` : "",
    context.componentStack ? `Component stack:\n${context.componentStack}` : "",
    context.stack ? `Stack:\n${context.stack}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Captures browser failures that never reach the React boundary, such as an
 * event handler or a rejected promise. The listeners never prevent the browser's
 * normal error behaviour; they only preserve context for recovery.
 */
export function installGlobalErrorCapture(): void {
  if (captureInstalled || typeof window === "undefined") return;
  captureInstalled = true;
  window.addEventListener("error", (event) => {
    const error = event.error ?? event.message ?? "Unknown browser error";
    recordClientError({
      code: "CLIENT_UNHANDLED_ERROR",
      error,
      source: event.filename ? `${event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}` : undefined,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    recordClientError({
      code: "CLIENT_UNHANDLED_REJECTION",
      error: event.reason ?? "Unhandled promise rejection",
    });
  });
}
