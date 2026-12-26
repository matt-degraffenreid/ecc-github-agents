import type { ModelTier } from "@ecc-github-agents/core";
import type { GatewayConfig } from "../config.js";
import {
  type FetchLike,
  InvalidUpstreamResponseError,
  type ProviderAdapter,
  type ProviderCompletionInput,
  type ProviderCompletionOutput,
  ProviderHttpError,
} from "./types.js";

function assertNonNegativeInt(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new InvalidUpstreamResponseError(
      "openai-compatible",
      `Upstream response missing valid non-negative integer "${field}"`,
    );
  }
  return value;
}

export class OpenAiCompatibleProviderAdapter implements ProviderAdapter {
  readonly name = "openai-compatible" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly models: GatewayConfig["models"]["openai-compatible"];
  private readonly fetchImpl: FetchLike;

  constructor(config: GatewayConfig, fetchImpl: FetchLike = fetch) {
    if (!config.openaiCompatibleApiKey || !config.openaiCompatibleBaseUrl) {
      throw new Error(
        "OPENAI_COMPATIBLE_API_KEY and OPENAI_COMPATIBLE_BASE_URL are required",
      );
    }
    this.apiKey = config.openaiCompatibleApiKey;
    this.baseUrl = config.openaiCompatibleBaseUrl.replace(/\/+$/, "");
    this.models = config.models["openai-compatible"];
    this.fetchImpl = fetchImpl;
  }

  resolveModel(tier: ModelTier): string {
    return this.models[tier];
  }

  isReady(): boolean {
    return this.apiKey.length > 0 && this.baseUrl.length > 0;
  }

  async complete(
    input: ProviderCompletionInput,
    signal: AbortSignal,
  ): Promise<ProviderCompletionOutput> {
    const model = this.resolveModel(input.tier);
    const messages: Array<{ role: string; content: string }> = [];
    if (input.systemPrefix !== undefined && input.systemPrefix.length > 0) {
      messages.push({ role: "system", content: input.systemPrefix });
    }
    for (const msg of input.messages) {
      messages.push({ role: msg.role, content: msg.content });
    }

    const endpoint = this.baseUrl.endsWith("/chat/completions")
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;

    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: input.maxTokens,
        messages,
      }),
      signal,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new ProviderHttpError(
        this.name,
        response.status,
        `OpenAI-compatible upstream returned HTTP ${response.status}`,
      );
    }

    return this.parseResponse(rawText, model);
  }

  private parseResponse(
    rawText: string,
    fallbackModel: string,
  ): ProviderCompletionOutput {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new InvalidUpstreamResponseError(
        this.name,
        "OpenAI-compatible upstream returned invalid JSON",
      );
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new InvalidUpstreamResponseError(
        this.name,
        "OpenAI-compatible upstream response must be a JSON object",
      );
    }

    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.choices) || obj.choices.length === 0) {
      throw new InvalidUpstreamResponseError(
        this.name,
        "OpenAI-compatible upstream response missing choices array",
      );
    }

    const firstChoice = obj.choices[0] as Record<string, unknown> | undefined;
    const message =
      firstChoice &&
      typeof firstChoice === "object" &&
      typeof firstChoice.message === "object" &&
      firstChoice.message !== null
        ? (firstChoice.message as Record<string, unknown>)
        : undefined;

    if (!message || typeof message.content !== "string") {
      throw new InvalidUpstreamResponseError(
        this.name,
        "OpenAI-compatible upstream response missing string message.content",
      );
    }

    if (
      typeof obj.usage !== "object" ||
      obj.usage === null ||
      Array.isArray(obj.usage)
    ) {
      throw new InvalidUpstreamResponseError(
        this.name,
        "OpenAI-compatible upstream response missing authoritative usage envelope",
      );
    }

    const usage = obj.usage as Record<string, unknown>;
    const inputTokens = assertNonNegativeInt(
      usage.prompt_tokens,
      "usage.prompt_tokens",
    );
    const outputTokens = assertNonNegativeInt(
      usage.completion_tokens,
      "usage.completion_tokens",
    );

    let cachedInputTokens = 0;
    if (
      typeof usage.prompt_tokens_details === "object" &&
      usage.prompt_tokens_details !== null &&
      !Array.isArray(usage.prompt_tokens_details)
    ) {
      const details = usage.prompt_tokens_details as Record<string, unknown>;
      if (details.cached_tokens !== undefined) {
        cachedInputTokens = Math.min(
          inputTokens,
          assertNonNegativeInt(
            details.cached_tokens,
            "usage.prompt_tokens_details.cached_tokens",
          ),
        );
      }
    }

    const model =
      typeof obj.model === "string" && obj.model.trim().length > 0
        ? obj.model.trim()
        : fallbackModel;

    return {
      model,
      content: message.content,
      usage: {
        inputTokens,
        cachedInputTokens,
        outputTokens,
      },
    };
  }
}
