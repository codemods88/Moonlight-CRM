export type AiChatRequest = {
  apiKey: string;
  baseUrl: string;
  model: string;
  system: string;
  user: string;
  maxOutputTokens: number;
  timeoutMs: number;
};

export type AiChatResult = {
  /** The HTTP status the provider answered with, even when the call succeeded. */
  status: number;
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

export type AiChat = (request: AiChatRequest) => Promise<AiChatResult>;

let testProvider: AiChat | null = null;

/** Tests inject a deterministic provider so no request leaves the process. */
export function setAiProviderForTests(provider: AiChat | null): void {
  testProvider = provider;
}

function integer(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/**
 * Calls an OpenAI-compatible chat-completions endpoint. The workspace supplies
 * the key; the deployment supplies the base URL and model.
 */
export async function runAiChat(request: AiChatRequest): Promise<AiChatResult> {
  if (testProvider) return testProvider(request);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let response: Response;
  try {
    response = await Promise.race([
      fetch(`${request.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${request.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          max_tokens: request.maxOutputTokens,
          temperature: 0.2,
        }),
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AiProviderError("The AI provider did not respond in time.")),
          request.timeoutMs,
        );
      }),
    ]);
  } catch (error) {
    if (error instanceof AiProviderError) throw error;
    throw new AiProviderError("The AI provider could not be reached.");
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response.ok) {
    // Provider bodies can echo request details; keep them out of user responses.
    const message =
      response.status === 401
        ? "The AI provider rejected the API key (401). Check the key source and endpoint host on the AI Copilot page."
        : `The AI provider rejected the request (${response.status}).`;
    throw new AiProviderError(message, response.status);
  }

  let body: {
    model?: unknown;
    choices?: { message?: { content?: unknown } }[];
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
  };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    throw new AiProviderError("The AI provider returned an unreadable response.", response.status);
  }

  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AiProviderError("The AI provider returned an empty response.", response.status);
  }

  const promptTokens = integer(body.usage?.prompt_tokens, 0);
  const completionTokens = integer(body.usage?.completion_tokens, 0);
  const totalTokens = integer(body.usage?.total_tokens, promptTokens + completionTokens);
  return {
    status: response.status,
    content,
    model: typeof body.model === "string" && body.model ? body.model : request.model,
    promptTokens,
    completionTokens,
    totalTokens,
  };
}
