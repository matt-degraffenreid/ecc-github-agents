import type { ModelTier } from "@ecc-github-agents/core";
import type { GatewayConfig } from "../config.js";
import {
  buildAnthropicMessagesPayload,
  type FetchLike,
  parseAnthropicResponse,
  type ProviderAdapter,
  type ProviderCompletionInput,
  type ProviderCompletionOutput,
  ProviderHttpError,
} from "./types.js";

export class AnthropicProviderAdapter implements ProviderAdapter {
  readonly name = "anthropic" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly promptCacheEnabled: boolean;
  private readonly models: GatewayConfig["models"]["anthropic"];
  private readonly fetchImpl: FetchLike;

  constructor(config: GatewayConfig, fetchImpl: FetchLike = fetch) {
    if (!config.anthropicApiKey) {
      throw new Error("ANTHROPIC_API_KEY is required for AnthropicProviderAdapter");
    }
    this.apiKey = config.anthropicApiKey;
    this.baseUrl = config.anthropicBaseUrl.replace(/\/+$/, "");
    this.promptCacheEnabled = config.promptCacheEnabled;
    this.models = config.models.anthropic;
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
    const payload = buildAnthropicMessagesPayload(
      input,
      this.promptCacheEnabled,
    );

    const body: Record<string, unknown> = {
      model,
      max_tokens: input.maxTokens,
      messages: payload.messages,
    };
    if (payload.system !== undefined) {
      body.system = payload.system;
    }

    const response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
      signal,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new ProviderHttpError(
        this.name,
        response.status,
        `Anthropic upstream returned HTTP ${response.status}`,
      );
    }

    return parseAnthropicResponse(this.name, rawText, model);
  }
}
