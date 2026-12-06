export class ApiError extends Error {
  status: number;
  code: string | null;
  requestId: string | null;
  details?: unknown;
  constructor(
    message: string,
    status = 500,
    details?: unknown,
    code: string | null = null,
    requestId: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

type RequestOptions = {
  signal?: AbortSignal;
  raw?: boolean;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const url = `/api${path}`;
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    headers: {},
    signal: options.signal,
  };
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    (init.headers as Record<string, string>)["X-Moonlight-CSRF"] = "1";
  }
  if (body !== undefined) {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (method === "GET") {
      await sleep(400);
      response = await fetch(url, init);
    } else {
      throw new ApiError("We could not reach the server. Check your connection and try again.", 0);
    }
  }

  if (!response.ok) {
    let message = "Something went wrong. Please try again.";
    let details: unknown;
    let code: string | null = null;
    let requestId: string | null = response.headers.get("x-request-id");
    try {
      const data = await response.json();
      if (typeof data?.error === "string") message = data.error;
      else if (typeof data?.message === "string") message = data.message;
      if (typeof data?.code === "string") code = data.code;
      if (typeof data?.requestId === "string") requestId = data.requestId;
      details = data;
    } catch {
      /* non-JSON error */
    }
    // 5xx responses are the ones support needs to trace. Keep the reference
    // visible wherever the existing toast or error state renders the message.
    if (response.status >= 500 && requestId && !message.includes(requestId)) {
      message = `${message} (Reference: ${requestId})`;
    }
    if (response.status === 401) {
      window.dispatchEvent(new CustomEvent("auth:expired"));
    }
    throw new ApiError(message, response.status, details, code, requestId);
  }

  if (options.raw) return response as unknown as T;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) return (await response.json()) as T;
  return (await response.text()) as unknown as T;
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>("GET", path, undefined, options),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string, body?: unknown) => request<T>("DELETE", path, body),
  download: async (path: string, filename: string) => {
    const response = await request<Response>("GET", path, undefined, { raw: true });
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  },
};

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}
