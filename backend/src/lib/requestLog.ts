/** Request paths are logged, so redact bearer secrets that appear in them. */
export function requestLogPath(path: string): string {
  return path
    .replace(/\/(invite|unsubscribe)\/[^/]+/g, "/$1/[redacted]")
    // Calendar feed and customer portal tokens are bearer secrets.
    .replace(/\/calendar\/feed\/[^/]+/g, "/calendar/feed/[redacted]")
    .replace(/\/portal\/(quotes|invoices|quote|invoice)\/[^/]+/g, "/portal/$1/[redacted]");
}
