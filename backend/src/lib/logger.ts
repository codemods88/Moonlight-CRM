export type LogLevel = "debug" | "info" | "warn" | "error";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY =
  /pass(word)?|secret|token|authorization|cookie|ciphertext|credential|api[-_]?key|private[-_]?key/i;

// Public identifiers that happen to contain a secret-ish word, such as the
// key's database id, must stay visible for correlation.
const SAFE_KEYS = new Set(["apiKeyId", "apiKeyPrefix", "keyId", "sessionId", "requestId"]);

function redactText(value: string): string {
  return value
    .replace(/(postgres(?:ql)?:\/\/)([^@\s]+)@/gi, "$1[redacted]@")
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [redacted]")
    .replace(
      /\b(password|passwd|secret|token|api[-_]?key|authorization)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1$2[redacted]",
    );
}

function configuredLevel(): LogLevel {
  const value = (process.env.LOG_LEVEL ?? "").toLowerCase();
  if (value === "debug" || value === "info" || value === "warn" || value === "error") return value;
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

/**
 * Deep-copies a value for logging while removing credential-shaped fields and
 * values. Strings are redacted and truncated so an accidental secret in a log
 * message or stack cannot escape verbatim.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") {
    const safe = redactText(value);
    return safe.length > 2000 ? `${safe.slice(0, 2000)}…` : safe;
  }
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message),
      stack: value.stack ? redactText(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => redact(entry, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = !SAFE_KEYS.has(key) && SECRET_KEY.test(key) ? "[redacted]" : redact(entry, depth + 1);
  }
  return output;
}

export type LogFields = Record<string, unknown>;

/** Writes one JSON line so log collectors can index fields without parsing prose. */
export function log(level: LogLevel, message: string, fields: LogFields = {}): void {
  if (ORDER[level] < ORDER[configuredLevel()]) return;
  const line = JSON.stringify({
    level,
    time: new Date().toISOString(),
    message,
    ...(redact(fields) as LogFields),
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

type BoundLogger = {
  debug: (message: string, fields?: LogFields) => void;
  info: (message: string, fields?: LogFields) => void;
  warn: (message: string, fields?: LogFields) => void;
  error: (message: string, fields?: LogFields) => void;
  child: (bindings: LogFields) => BoundLogger;
};

function bind(bindings: LogFields): BoundLogger {
  return {
    debug: (message, fields = {}) => log("debug", message, { ...bindings, ...fields }),
    info: (message, fields = {}) => log("info", message, { ...bindings, ...fields }),
    warn: (message, fields = {}) => log("warn", message, { ...bindings, ...fields }),
    error: (message, fields = {}) => log("error", message, { ...bindings, ...fields }),
    child: (extra) => bind({ ...bindings, ...extra }),
  };
}

export const logger: BoundLogger = bind({});

/** Normalises an unknown error into log-safe fields. */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: redactText(error.message),
      stack: error.stack ? redactText(error.stack) : undefined,
    };
  }
  return { errorMessage: redactText(String(error)) };
}
