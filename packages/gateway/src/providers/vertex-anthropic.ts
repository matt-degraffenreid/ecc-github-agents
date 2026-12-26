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

export class VertexAnthropicProviderAdapter implements ProviderAdapter {
  readonly name = "vertex-anthropic" as const;
  private readonly projectId: string;
  private readonly accessToken: string;
  private readonly region: string;
  private readonly baseUrl: string;
  private readonly promptCacheEnabled: boolean;
  private readonly models: GatewayConfig["models"]["vertex-anthropic"];
  private readonly fetchImpl: FetchLike;

  constructor(config: GatewayConfig, fetchImpl: FetchLike = fetch) {
    if (!config.vertexProjectId || !config.vertexAccessToken || !config.vertexBaseUrl) {
      throw new Error(
        "VERTEX_PROJECT_ID, VERTEX_ACCESS_TOKEN, and VERTEX_BASE_URL are required",
      );
    }
    this.projectId = config.vertexProjectId;
    this.accessToken = config.vertexAccessToken;
    this.region = config.vertexRegion;
    this.baseUrl = config.vertexBaseUrl.replace(/\/+$/, "");
    this.promptCacheEnabled = config.promptCacheEnabled;
    this.models = config.models["vertex-anthropic"];
    this.fetchImpl = fetchImpl;
  }

  resolveModel(tier: ModelTier): string {
    return this.models[tier];
  }

  isReady(): boolean {
    return (
      this.projectId.length > 0 &&
      this.accessToken.length > 0 &&
      this.baseUrl.length > 0
    );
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
      anthropic_version: "vertex-2023-10-16",
      max_tokens: input.maxTokens,
      messages: payload.messages,
    };
    if (payload.system !== undefined) {
      body.system = payload.system;
    }

    const endpoint = `${this.baseUrl}/v1/projects/${encodeURIComponent(this.projectId)}/locations/${encodeURIComponent(this.region)}/publishers/anthropic/models/${encodeURIComponent(model)}:rawPredict`;

    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.accessToken}`,
      },
      body: JSON.stringify(body),
      signal,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new ProviderHttpError(
        this.name,
        response.status,
        `Vertex Anthropic upstream returned HTTP ${response.status}`,
      );
    }

    return parseAnthropicResponse(this.name, rawText, model);
  }
}
