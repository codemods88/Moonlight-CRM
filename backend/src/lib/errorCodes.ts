/**
 * Stable error codes are part of the API contract. Keep existing codes stable:
 * runbooks, dashboards and support tickets refer to them. Add a new code instead
 * of renaming one, and keep `errorCodeForStatus` as the fallback for routes that
 * do not need a more specific code.
 */
export const ERROR_CODES = {
  VALIDATION_ERROR: { status: 400, summary: "The request could not be accepted as sent." },
  AUTH_REQUIRED: { status: 401, summary: "No valid signed-in session was found." },
  FORBIDDEN: { status: 403, summary: "The signed-in user is not allowed to do that." },
  NOT_FOUND: { status: 404, summary: "The requested resource does not exist." },
  CONFLICT: { status: 409, summary: "The request conflicts with current data." },
  PAYLOAD_TOO_LARGE: { status: 413, summary: "The request body is too large." },
  RATE_LIMITED: { status: 429, summary: "Too many requests arrived in a short period." },
  INTERNAL_ERROR: { status: 500, summary: "An unexpected server error occurred." },
  UPSTREAM_ERROR: { status: 502, summary: "A dependency returned an unusable response." },
  SERVICE_UNAVAILABLE: { status: 503, summary: "The service or a required dependency is unavailable." },
  DB_UNAVAILABLE: { status: 503, summary: "The database health check failed." },
  CSRF_REQUIRED: { status: 403, summary: "A cookie-authenticated mutation was missing its CSRF header." },
  MFA_REQUIRED: { status: 403, summary: "Administrator MFA enrolment is required." },
  BOOTSTRAP_SETUP_REQUIRED: { status: 403, summary: "The first Super Admin must finish security setup." },
  EMAIL_VERIFICATION_REQUIRED: { status: 403, summary: "The account must verify its email first." },
  SETUP_TOKEN_REQUIRED: { status: 400, summary: "A one-time workspace setup token is required." },
  SETUP_TOKEN_RATE_LIMITED: { status: 429, summary: "Too many incorrect setup-token attempts." },
  BOOTSTRAP_OWNER_MISMATCH: { status: 403, summary: "The first workspace must be claimed by its configured owner." },
  WORKSPACE_BOOTSTRAP_IN_PROGRESS: { status: 409, summary: "Another request is claiming the first workspace." },
  WORKSPACE_BOOTSTRAP_CLAIM_LOST: { status: 409, summary: "This request lost the race to claim the first workspace." },
  PROCESS_UNCAUGHT_EXCEPTION: { status: 500, summary: "The server process stopped on an uncaught exception." },
  PROCESS_UNHANDLED_REJECTION: { status: 500, summary: "The server process stopped on an unhandled rejection." },
  PROCESS_STARTUP_FAILED: { status: 500, summary: "The server could not finish starting." },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

const STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  400: "VALIDATION_ERROR",
  401: "AUTH_REQUIRED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  422: "VALIDATION_ERROR",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
  502: "UPSTREAM_ERROR",
  503: "SERVICE_UNAVAILABLE",
};

/** Returns a stable code even for an unusual HTTP status. */
export function errorCodeForStatus(status: number): string {
  return STATUS_CODES[status] ?? `HTTP_${status}`;
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && value in ERROR_CODES;
}
