import type { ProviderName } from "@ecc-github-agents/core";
import {
  DEFAULT_GCP_METADATA_TOKEN_URL,
  type VertexAuthMode,
} from "./providers/gcp-metadata-token.js";

export type { VertexAuthMode };

export class GatewayConfigError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GatewayConfigError";
    this.code = code;
  }
}

export interface ProviderModelsConfig {
  readonly fast: string;
  readonly standard: string;
  readonly reasoning: string;
}

export interface ProviderSpecificConfig {
  readonly anthropicApiKey?: string;
  readonly anthropicBaseUrl: string;
  readonly openaiCompatibleApiKey?: string;
  readonly openaiCompatibleBaseUrl?: string;
  readonly vertexProjectId?: string;
  readonly vertexAccessToken?: string;
  readonly vertexAuthMode: VertexAuthMode;
  readonly vertexRegion: string;
  readonly vertexBaseUrl?: string;
  readonly vertexMetadataUrl: string;
  readonly bedrockBearerToken?: string;
  readonly awsAccessKeyId?: string;
  readonly awsSecretAccessKey?: string;
  readonly awsSessionToken?: string;
  readonly awsRegion: string;
  readonly bedrockBaseUrl?: string;
  readonly mockScenarioPath?: string;
  readonly mockCapturePath?: string;
  readonly models: Readonly<Record<ProviderName, ProviderModelsConfig>>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

export function assertHttpsOrLoopbackUrl(
  rawUrl: string,
  errorCode: string,
  label: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GatewayConfigError(errorCode, `${label} must be a valid URL`);
  }
  if (parsed.protocol === "https:") {
    return parsed.toString().replace(/\/+$/, "");
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return parsed.toString().replace(/\/+$/, "");
  }
  throw new GatewayConfigError(
    errorCode,
    `${label} must use https:// (http:// is permitted strictly for loopback hosts)`,
  );
}

export function assertVertexMetadataUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new GatewayConfigError(
      "INSECURE_PROVIDER_URL",
      "VERTEX_METADATA_URL cannot be empty",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new GatewayConfigError(
      "INSECURE_PROVIDER_URL",
      "VERTEX_METADATA_URL must be a valid URL",
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new GatewayConfigError(
      "INSECURE_PROVIDER_URL",
      "VERTEX_METADATA_URL must not contain credentials",
    );
  }
  if (parsed.protocol !== "http:") {
    throw new GatewayConfigError(
      "INSECURE_PROVIDER_URL",
      "VERTEX_METADATA_URL must use http://",
    );
  }
  const normalizedHost = parsed.hostname.toLowerCase();
  const isOfficialMetadata =
    normalizedHost === "metadata.google.internal" &&
    parsed.pathname.startsWith("/computeMetadata/v1/");
  if (isOfficialMetadata || isLoopbackHost(normalizedHost)) {
    return parsed.toString();
  }
  throw new GatewayConfigError(
    "INSECURE_PROVIDER_URL",
    "VERTEX_METADATA_URL must target metadata.google.internal/computeMetadata/v1/... or a loopback host",
  );
}

export function parseNonEmptyOptional(
  raw: string | undefined,
  defaultValue: string,
  errorCode: string,
  name: string,
): string {
  if (raw === undefined) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new GatewayConfigError(errorCode, `${name} cannot be empty`);
  }
  return trimmed;
}

export function loadProviderSpecificConfig(
  provider: ProviderName,
  env: Record<string, string | undefined>,
): ProviderSpecificConfig {
  let anthropicApiKey: string | undefined;
  let anthropicBaseUrl = "https://api.anthropic.com";

  let openaiCompatibleApiKey: string | undefined;
  let openaiCompatibleBaseUrl: string | undefined;

  let vertexProjectId: string | undefined;
  let vertexAccessToken: string | undefined;
  let vertexAuthMode: VertexAuthMode = "static";
  let vertexRegion = "us-east5";
  let vertexBaseUrl: string | undefined;
  let vertexMetadataUrl = DEFAULT_GCP_METADATA_TOKEN_URL;

  let bedrockBearerToken: string | undefined;
  let awsAccessKeyId: string | undefined;
  let awsSecretAccessKey: string | undefined;
  let awsSessionToken: string | undefined;
  let awsRegion = "us-east-1";
  let bedrockBaseUrl: string | undefined;

  let mockScenarioPath: string | undefined;
  let mockCapturePath: string | undefined;

  if (provider === "anthropic") {
    const key = env.ANTHROPIC_API_KEY?.trim();
    if (!key) {
      throw new GatewayConfigError(
        "MISSING_PROVIDER_CREDENTIAL",
        "ANTHROPIC_API_KEY is required when GATEWAY_PROVIDER=anthropic",
      );
    }
    anthropicApiKey = key;
    anthropicBaseUrl = assertHttpsOrLoopbackUrl(
      parseNonEmptyOptional(
        env.ANTHROPIC_BASE_URL,
        "https://api.anthropic.com",
        "INSECURE_PROVIDER_URL",
        "ANTHROPIC_BASE_URL",
      ),
      "INSECURE_PROVIDER_URL",
      "ANTHROPIC_BASE_URL",
    );
  } else if (provider === "openai-compatible") {
    const key = env.OPENAI_COMPATIBLE_API_KEY?.trim();
    const base = env.OPENAI_COMPATIBLE_BASE_URL?.trim();
    if (!key || !base) {
      throw new GatewayConfigError(
        "MISSING_PROVIDER_CREDENTIAL",
        "OPENAI_COMPATIBLE_API_KEY and OPENAI_COMPATIBLE_BASE_URL are required when GATEWAY_PROVIDER=openai-compatible",
      );
    }
    openaiCompatibleApiKey = key;
    openaiCompatibleBaseUrl = assertHttpsOrLoopbackUrl(
      base,
      "INSECURE_PROVIDER_URL",
      "OPENAI_COMPATIBLE_BASE_URL",
    );
  } else if (provider === "vertex-anthropic") {
    if (env.VERTEX_AUTH_MODE !== undefined) {
      const trimmedAuthMode = env.VERTEX_AUTH_MODE.trim();
      if (trimmedAuthMode !== "static" && trimmedAuthMode !== "metadata") {
        throw new GatewayConfigError(
          "INVALID_PROVIDER_CONFIG",
          'VERTEX_AUTH_MODE must be "static" or "metadata"',
        );
      }
      vertexAuthMode = trimmedAuthMode;
    }

    const project = env.VERTEX_PROJECT_ID?.trim();
    if (!project) {
      throw new GatewayConfigError(
        "MISSING_PROVIDER_CREDENTIAL",
        "VERTEX_PROJECT_ID is required when GATEWAY_PROVIDER=vertex-anthropic",
      );
    }
    vertexProjectId = project;

    if (vertexAuthMode === "static") {
      const token = env.VERTEX_ACCESS_TOKEN?.trim();
      if (!token) {
        throw new GatewayConfigError(
          "MISSING_PROVIDER_CREDENTIAL",
          "VERTEX_ACCESS_TOKEN is required when GATEWAY_PROVIDER=vertex-anthropic and VERTEX_AUTH_MODE=static",
        );
      }
      vertexAccessToken = token;
    }

    vertexRegion = parseNonEmptyOptional(
      env.VERTEX_REGION,
      "us-east5",
      "INVALID_PROVIDER_CONFIG",
      "VERTEX_REGION",
    );
    if (!/^[a-z0-9-]+$/.test(vertexRegion)) {
      throw new GatewayConfigError(
        "INVALID_PROVIDER_CONFIG",
        "VERTEX_REGION must match /^[a-z0-9-]+$/",
      );
    }

    const rawVertexUrl =
      env.VERTEX_BASE_URL?.trim() ||
      (vertexRegion === "global"
        ? "https://aiplatform.googleapis.com"
        : `https://${vertexRegion}-aiplatform.googleapis.com`);
    vertexBaseUrl = assertHttpsOrLoopbackUrl(
      rawVertexUrl,
      "INSECURE_PROVIDER_URL",
      "VERTEX_BASE_URL",
    );

    if (env.VERTEX_METADATA_URL !== undefined) {
      vertexMetadataUrl = assertVertexMetadataUrl(env.VERTEX_METADATA_URL);
    }
  } else if (provider === "bedrock-anthropic") {
    const bearer = env.AWS_BEARER_TOKEN_BEDROCK?.trim();
    const accessKey = env.AWS_ACCESS_KEY_ID?.trim();
    const secretKey = env.AWS_SECRET_ACCESS_KEY?.trim();
    if (!bearer && !(accessKey && secretKey)) {
      throw new GatewayConfigError(
        "MISSING_PROVIDER_CREDENTIAL",
        "AWS_BEARER_TOKEN_BEDROCK or AWS_ACCESS_KEY_ID+AWS_SECRET_ACCESS_KEY is required when GATEWAY_PROVIDER=bedrock-anthropic",
      );
    }
    bedrockBearerToken = bearer || undefined;
    awsAccessKeyId = accessKey || undefined;
    awsSecretAccessKey = secretKey || undefined;
    awsSessionToken = env.AWS_SESSION_TOKEN?.trim() || undefined;
    awsRegion = parseNonEmptyOptional(
      env.AWS_REGION,
      "us-east-1",
      "INVALID_PROVIDER_CONFIG",
      "AWS_REGION",
    );
    const rawBedrockUrl =
      env.BEDROCK_BASE_URL?.trim() ||
      `https://bedrock-runtime.${awsRegion}.amazonaws.com`;
    bedrockBaseUrl = assertHttpsOrLoopbackUrl(
      rawBedrockUrl,
      "INSECURE_PROVIDER_URL",
      "BEDROCK_BASE_URL",
    );
  } else if (provider === "mock") {
    const scenario = env.ECC_MOCK_SCENARIO?.trim();
    if (scenario) {
      mockScenarioPath = scenario;
    }
    // Strictly honored ONLY when GATEWAY_PROVIDER === "mock"
    const capture = env.ECC_MOCK_CAPTURE_PATH?.trim();
    if (capture) {
      mockCapturePath = capture;
    }
  }

  const models: Record<ProviderName, ProviderModelsConfig> = {
    anthropic: {
      fast: env.ANTHROPIC_MODEL_FAST?.trim() || "claude-haiku-4-5-20251001",
      standard:
        env.ANTHROPIC_MODEL_STANDARD?.trim() || "claude-sonnet-4-5-20250929",
      reasoning:
        env.ANTHROPIC_MODEL_REASONING?.trim() || "claude-opus-4-1-20250805",
    },
    "openai-compatible": {
      fast: env.OPENAI_COMPATIBLE_MODEL_FAST?.trim() || "gpt-4o-mini",
      standard: env.OPENAI_COMPATIBLE_MODEL_STANDARD?.trim() || "gpt-4o",
      reasoning: env.OPENAI_COMPATIBLE_MODEL_REASONING?.trim() || "o3-mini",
    },
    "vertex-anthropic": {
      fast: env.VERTEX_MODEL_FAST?.trim() || "claude-haiku-4-5@20251001",
      standard:
        env.VERTEX_MODEL_STANDARD?.trim() || "claude-sonnet-4-5@20250929",
      reasoning:
        env.VERTEX_MODEL_REASONING?.trim() || "claude-opus-4-1@20250805",
    },
    "bedrock-anthropic": {
      fast:
        env.BEDROCK_MODEL_FAST?.trim() ||
        "anthropic.claude-3-5-haiku-20241022-v1:0",
      standard:
        env.BEDROCK_MODEL_STANDARD?.trim() ||
        "anthropic.claude-sonnet-4-5-20250929-v1:0",
      reasoning:
        env.BEDROCK_MODEL_REASONING?.trim() ||
        "anthropic.claude-opus-4-1-20250805-v1:0",
    },
    mock: {
      fast: "mock-fast-v1",
      standard: "mock-standard-v1",
      reasoning: "mock-reasoning-v1",
    },
  };

  return {
    anthropicApiKey,
    anthropicBaseUrl,
    openaiCompatibleApiKey,
    openaiCompatibleBaseUrl,
    vertexProjectId,
    vertexAccessToken,
    vertexAuthMode,
    vertexRegion,
    vertexBaseUrl,
    vertexMetadataUrl,
    bedrockBearerToken,
    awsAccessKeyId,
    awsSecretAccessKey,
    awsSessionToken,
    awsRegion,
    bedrockBaseUrl,
    mockScenarioPath,
    mockCapturePath,
    models,
  };
}
