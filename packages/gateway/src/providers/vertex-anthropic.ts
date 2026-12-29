import type { ModelTier } from "@ecc-github-agents/core";
import type { GatewayConfig } from "../config.js";
import {
  GcpMetadataTokenProvider,
  type GcpAccessTokenProvider,
  type VertexAuthMode,
} from "./gcp-metadata-token.js";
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
  private readonly authMode: VertexAuthMode;
  private readonly accessToken?: string;
  private readonly tokenProvider?: GcpAccessTokenProvider;
  private readonly region: string;
  private readonly baseUrl: string;
  private readonly promptCacheEnabled: boolean;
  private readonly models: GatewayConfig["models"]["vertex-anthropic"];
  private readonly fetchImpl: FetchLike;

  constructor(
    config: GatewayConfig,
    fetchImpl: FetchLike = fetch,
    tokenProvider?: GcpAccessTokenProvider,
  ) {
    if (!config.vertexProjectId || !config.vertexBaseUrl) {
      throw new Error("VERTEX_PROJECT_ID and VERTEX_BASE_URL are required");
    }
    this.authMode = config.vertexAuthMode;
    if (this.authMode === "metadata") {
      this.tokenProvider =
        tokenProvider ??
        new GcpMetadataTokenProvider({
          metadataUrl: config.vertexMetadataUrl,
          fetchImpl,
        });
    } else {
      if (!config.vertexAccessToken) {
        throw new Error(
          "VERTEX_ACCESS_TOKEN is required when VERTEX_AUTH_MODE=static",
        );
      }
      this.accessToken = config.vertexAccessToken;
    }
    this.projectId = config.vertexProjectId;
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
    if (this.projectId.length === 0 || this.baseUrl.length === 0) {
      return false;
    }
    return this.authMode === "metadata"
      ? this.tokenProvider !== undefined
      : Boolean(this.accessToken && this.accessToken.length > 0);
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

    const serializedBody = JSON.stringify(body);
    const endpoint = `${this.baseUrl}/v1/projects/${encodeURIComponent(this.projectId)}/locations/${encodeURIComponent(this.region)}/publishers/anthropic/models/${encodeURIComponent(model)}:rawPredict`;

    if (this.authMode === "static") {
      const response = await this.sendPredict(
        endpoint,
        serializedBody,
        this.accessToken as string,
        signal,
      );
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

    const provider = this.tokenProvider;
    if (!provider) {
      throw new ProviderHttpError(
        this.name,
        502,
        "Vertex metadata token provider is not initialized",
        false,
      );
    }

    const token = await provider.getAccessToken(signal);
    let response = await this.sendPredict(
      endpoint,
      serializedBody,
      token,
      signal,
    );
    if (response.status === 401) {
      await response.text().catch(() => "");
      provider.invalidate();
      const freshToken = await provider.getAccessToken(signal);
      response = await this.sendPredict(
        endpoint,
        serializedBody,
        freshToken,
        signal,
      );
    }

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

  private async sendPredict(
    endpoint: string,
    serializedBody: string,
    bearerToken: string,
    signal: AbortSignal,
  ): Promise<Response> {
    return this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearerToken}`,
      },
      body: serializedBody,
      signal,
    });
  }
}
