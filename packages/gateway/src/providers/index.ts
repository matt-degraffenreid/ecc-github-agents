import type { GatewayConfig } from "../config.js";
import { AnthropicProviderAdapter } from "./anthropic.js";
import { BedrockAnthropicProviderAdapter } from "./bedrock-anthropic.js";
import { MockProviderAdapter } from "./mock.js";
import { OpenAiCompatibleProviderAdapter } from "./openai-compatible.js";
import type { FetchLike, ProviderAdapter } from "./types.js";
import { VertexAnthropicProviderAdapter } from "./vertex-anthropic.js";

export * from "./types.js";
export * from "./gcp-metadata-token.js";
export * from "./anthropic.js";
export * from "./openai-compatible.js";
export * from "./vertex-anthropic.js";
export * from "./bedrock-anthropic.js";
export * from "./mock.js";

export function createProviderAdapter(
  config: GatewayConfig,
  fetchImpl: FetchLike = fetch,
): ProviderAdapter {
  switch (config.provider) {
    case "anthropic":
      return new AnthropicProviderAdapter(config, fetchImpl);
    case "openai-compatible":
      return new OpenAiCompatibleProviderAdapter(config, fetchImpl);
    case "vertex-anthropic":
      return new VertexAnthropicProviderAdapter(config, fetchImpl);
    case "bedrock-anthropic":
      return new BedrockAnthropicProviderAdapter(config, fetchImpl);
    case "mock":
      return new MockProviderAdapter(config);
  }
}
