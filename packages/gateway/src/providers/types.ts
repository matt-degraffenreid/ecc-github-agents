import type {
  GatewayMessage,
  GatewayRequestV1,
  GatewayUsage,
  ModelTier,
  ProviderName,
} from "@ecc-github-agents/core";

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface ProviderCompletionInput {
  readonly requestId: string;
  readonly runId: string;
  readonly agent: string;
  readonly tier: ModelTier;
  readonly maxTokens: number;
  readonly systemPrefix?: string;
  readonly messages: readonly GatewayMessage[];
  readonly metadata?: GatewayRequestV1["metadata"];
}

export interface ProviderCompletionOutput {
  readonly model: string;
  readonly content: string;
  readonly usage: GatewayUsage;
  readonly costUsdOverride?: number;
}

export interface ProviderAdapter {
  readonly name: ProviderName;
  resolveModel(tier: ModelTier): string;
  complete(
    input: ProviderCompletionInput,
    signal: AbortSignal,
  ): Promise<ProviderCompletionOutput>;
  isReady(): boolean;
  /**
   * Optional provider-specific minimum USD reservation floor (used by mock
   * scenarios with explicit `costUsd` overrides to prevent concurrent overshoot).
   */
  estimateCostFloorUsd?(
    input: Pick<ProviderCompletionInput, "agent" | "tier" | "metadata">,
  ): number | undefined;
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

export function isRetryableHttpStatus(statusCode: number): boolean {
  return RETRYABLE_HTTP_STATUSES.has(statusCode);
}

export class ProviderHttpError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly provider: ProviderName;

  constructor(
    provider: ProviderName,
    statusCode: number,
    message: string,
    retryable: boolean = isRetryableHttpStatus(statusCode),
  ) {
    super(message);
    this.name = "ProviderHttpError";
    this.provider = provider;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export class InvalidUpstreamResponseError extends Error {
  readonly provider: ProviderName;

  constructor(provider: ProviderName, message: string) {
    super(message);
    this.name = "InvalidUpstreamResponseError";
    this.provider = provider;
  }
}

export class UpstreamTimeoutError extends Error {
  readonly provider: ProviderName;

  constructor(provider: ProviderName, message: string) {
    super(message);
    this.name = "UpstreamTimeoutError";
    this.provider = provider;
  }
}

export interface AnthropicSystemBlock {
  readonly type: "text";
  readonly text: string;
  readonly cache_control?: { readonly type: "ephemeral" };
}

export interface AnthropicMessagePayload {
  readonly system?: AnthropicSystemBlock[];
  readonly messages: Array<{ readonly role: "user" | "assistant"; readonly content: string }>;
}

/**
 * Formats system prefix and messages for Anthropic-family APIs, tagging
 * `systemPrefix` with `cache_control: { type: "ephemeral" }` when enabled.
 */
export function buildAnthropicMessagesPayload(
  input: ProviderCompletionInput,
  promptCacheEnabled: boolean,
): AnthropicMessagePayload {
  const systemBlocks: AnthropicSystemBlock[] = [];
  if (input.systemPrefix !== undefined && input.systemPrefix.length > 0) {
    systemBlocks.push(
      promptCacheEnabled
        ? {
            type: "text",
            text: input.systemPrefix,
            cache_control: { type: "ephemeral" },
          }
        : {
            type: "text",
            text: input.systemPrefix,
          },
    );
  }

  const conversational: Array<{ role: "user" | "assistant"; content: string }> =
    [];
  for (const msg of input.messages) {
    if (msg.role === "system") {
      if (msg.content.length > 0) {
        systemBlocks.push({ type: "text", text: msg.content });
      }
    } else {
      conversational.push({ role: msg.role, content: msg.content });
    }
  }

  if (conversational.length === 0) {
    const fallbackText =
      input.messages.map((m) => m.content).join("\n") || "continue";
    conversational.push({ role: "user", content: fallbackText });
  }

  return systemBlocks.length > 0
    ? { system: systemBlocks, messages: conversational }
    : { messages: conversational };
}

function assertNonNegativeInt(
  value: unknown,
  provider: ProviderName,
  field: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new InvalidUpstreamResponseError(
      provider,
      `Upstream response missing valid non-negative integer "${field}"`,
    );
  }
  return value;
}

/**
 * Strictly parses an Anthropic Messages API response envelope (shared by
 * `anthropic`, `vertex-anthropic`, and `bedrock-anthropic`). Fails closed on
 * malformed JSON, missing text blocks, or missing/invalid `usage` counts.
 */
export function parseAnthropicResponse(
  provider: ProviderName,
  rawBody: string,
  fallbackModel: string,
): ProviderCompletionOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new InvalidUpstreamResponseError(
      provider,
      "Upstream provider returned invalid JSON",
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InvalidUpstreamResponseError(
      provider,
      "Upstream provider response must be a JSON object",
    );
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.content) || obj.content.length === 0) {
    throw new InvalidUpstreamResponseError(
      provider,
      "Upstream provider response missing non-empty content array",
    );
  }

  const textParts: string[] = [];
  for (const block of obj.content) {
    if (
      typeof block === "object" &&
      block !== null &&
      (block as Record<string, unknown>).type === "text" &&
      typeof (block as Record<string, unknown>).text === "string"
    ) {
      textParts.push((block as Record<string, unknown>).text as string);
    }
  }

  if (textParts.length === 0) {
    throw new InvalidUpstreamResponseError(
      provider,
      "Upstream provider response contained no text content blocks",
    );
  }

  if (
    typeof obj.usage !== "object" ||
    obj.usage === null ||
    Array.isArray(obj.usage)
  ) {
    throw new InvalidUpstreamResponseError(
      provider,
      "Upstream provider response missing authoritative usage envelope",
    );
  }

  const usage = obj.usage as Record<string, unknown>;
  const rawInputTokens = assertNonNegativeInt(
    usage.input_tokens,
    provider,
    "usage.input_tokens",
  );
  const outputTokens = assertNonNegativeInt(
    usage.output_tokens,
    provider,
    "usage.output_tokens",
  );

  const cachedInputTokens =
    usage.cache_read_input_tokens !== undefined
      ? assertNonNegativeInt(
          usage.cache_read_input_tokens,
          provider,
          "usage.cache_read_input_tokens",
        )
      : 0;
  const cacheCreationTokens =
    usage.cache_creation_input_tokens !== undefined
      ? assertNonNegativeInt(
          usage.cache_creation_input_tokens,
          provider,
          "usage.cache_creation_input_tokens",
        )
      : 0;

  const model =
    typeof obj.model === "string" && obj.model.trim().length > 0
      ? obj.model.trim()
      : fallbackModel;

  return {
    model,
    content: textParts.join(""),
    usage: {
      inputTokens: rawInputTokens + cacheCreationTokens + cachedInputTokens,
      cachedInputTokens,
      outputTokens,
    },
  };
}

export interface RetryOptions {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly timeoutMs: number;
  readonly provider: ProviderName;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

/**
 * Executes an upstream provider call with narrow retry policy:
 * - Retries up to `maxRetries` (default 3) ONLY on 429/500/502/503/504/529,
 *   timeout, or transient network failures.
 * - Enforces 0 retries on 400/401/403/422 or malformed upstream responses.
 * - Never downgrades model tier.
 */
export async function withUpstreamRetry<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options: RetryOptions,
  outerSignal?: AbortSignal,
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 3);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 150);

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const attemptController = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      attemptController.abort(new UpstreamTimeoutError(options.provider, "Upstream provider request timed out"));
    }, options.timeoutMs);

    const onOuterAbort = (): void => {
      attemptController.abort(outerSignal?.reason ?? new Error("Request aborted"));
    };
    if (outerSignal?.aborted) {
      clearTimeout(timer);
      throw new UpstreamTimeoutError(options.provider, "Request aborted before upstream dispatch");
    }
    outerSignal?.addEventListener("abort", onOuterAbort, { once: true });

    try {
      const result = await operation(attemptController.signal);
      clearTimeout(timer);
      outerSignal?.removeEventListener("abort", onOuterAbort);
      return result;
    } catch (err) {
      clearTimeout(timer);
      outerSignal?.removeEventListener("abort", onOuterAbort);

      if (err instanceof InvalidUpstreamResponseError) {
        throw err;
      }

      if (err instanceof ProviderHttpError) {
        lastError = err;
        if (!err.retryable || attempt >= maxRetries) {
          throw err;
        }
      } else if (timedOut || err instanceof UpstreamTimeoutError || isAbortError(err)) {
        const timeoutErr =
          err instanceof UpstreamTimeoutError
            ? err
            : new UpstreamTimeoutError(
                options.provider,
                "Upstream provider request timed out",
              );
        lastError = timeoutErr;
        if (outerSignal?.aborted || attempt >= maxRetries) {
          throw timeoutErr;
        }
      } else {
        // Network error (e.g. ECONNRESET / TypeError from fetch) -> retryable
        lastError = err;
        if (attempt >= maxRetries) {
          throw new ProviderHttpError(
            options.provider,
            502,
            "Upstream provider network error",
            true,
          );
        }
      }

      const jitter = baseDelayMs > 0 ? Math.floor(Math.random() * baseDelayMs) : 0;
      const delay = baseDelayMs * 2 ** attempt + jitter;
      await sleepWithAbort(delay, outerSignal);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new ProviderHttpError(options.provider, 502, "Upstream request exhausted", true);
}
