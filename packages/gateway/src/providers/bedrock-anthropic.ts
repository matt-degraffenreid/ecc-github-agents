import crypto from "node:crypto";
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

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

/**
 * RFC-3986 URI encoding required by AWS SigV4 (encodes !'()* as well as
 * standard encodeURIComponent characters).
 */
export function uriEncodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Computes AWS Signature Version 4 headers. For non-S3 services (including
 * `bedrock`), each CanonicalURI path segment is RFC-3986 URI-encoded twice per
 * AWS SigV4 specification (e.g. `:` -> `%3A` in HTTP path -> `%253A` in CanonicalURI).
 */
export function signAwsSigV4Headers(params: {
  url: URL;
  method: string;
  body: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  now?: Date;
}): Record<string, string> {
  const now = params.now ?? new Date();
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const amzDate = iso.slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(params.body);

  const canonicalHeadersList: Array<[string, string]> = [
    ["content-type", "application/json"],
    ["host", params.url.host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (params.sessionToken) {
    canonicalHeadersList.push(["x-amz-security-token", params.sessionToken]);
  }
  canonicalHeadersList.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = canonicalHeadersList
    .map(([k, v]) => `${k}:${v}\n`)
    .join("");
  const signedHeaders = canonicalHeadersList.map(([k]) => k).join(";");

  const canonicalUri = params.url.pathname
    .split("/")
    .map((segment) => {
      const decoded = decodeURIComponent(segment);
      const encodedOnce = uriEncodeRfc3986(decoded);
      return params.service === "s3"
        ? encodedOnce
        : uriEncodeRfc3986(encodedOnce);
    })
    .join("/");

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, params.service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (params.sessionToken) {
    headers["x-amz-security-token"] = params.sessionToken;
  }
  return headers;
}

export class BedrockAnthropicProviderAdapter implements ProviderAdapter {
  readonly name = "bedrock-anthropic" as const;
  private readonly bearerToken?: string;
  private readonly accessKeyId?: string;
  private readonly secretAccessKey?: string;
  private readonly sessionToken?: string;
  private readonly region: string;
  private readonly baseUrl: string;
  private readonly promptCacheEnabled: boolean;
  private readonly models: GatewayConfig["models"]["bedrock-anthropic"];
  private readonly fetchImpl: FetchLike;

  constructor(config: GatewayConfig, fetchImpl: FetchLike = fetch) {
    if (
      !config.bedrockBaseUrl ||
      (!config.bedrockBearerToken &&
        !(config.awsAccessKeyId && config.awsSecretAccessKey))
    ) {
      throw new Error(
        "Bedrock credentials (AWS_BEARER_TOKEN_BEDROCK or AWS_ACCESS_KEY_ID+AWS_SECRET_ACCESS_KEY) are required",
      );
    }
    this.bearerToken = config.bedrockBearerToken;
    this.accessKeyId = config.awsAccessKeyId;
    this.secretAccessKey = config.awsSecretAccessKey;
    this.sessionToken = config.awsSessionToken;
    this.region = config.awsRegion;
    this.baseUrl = config.bedrockBaseUrl.replace(/\/+$/, "");
    this.promptCacheEnabled = config.promptCacheEnabled;
    this.models = config.models["bedrock-anthropic"];
    this.fetchImpl = fetchImpl;
  }

  resolveModel(tier: ModelTier): string {
    return this.models[tier];
  }

  isReady(): boolean {
    return (
      this.baseUrl.length > 0 &&
      (Boolean(this.bearerToken) ||
        Boolean(this.accessKeyId && this.secretAccessKey))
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

    const bodyObj: Record<string, unknown> = {
      anthropic_version: "bedrock-2023-05-31",
      max_tokens: input.maxTokens,
      messages: payload.messages,
    };
    if (payload.system !== undefined) {
      bodyObj.system = payload.system;
    }
    const bodyString = JSON.stringify(bodyObj);

    const endpoint = `${this.baseUrl}/model/${uriEncodeRfc3986(model)}/invoke`;
    const headers: Record<string, string> = this.bearerToken
      ? {
          "content-type": "application/json",
          authorization: `Bearer ${this.bearerToken}`,
        }
      : signAwsSigV4Headers({
          url: new URL(endpoint),
          method: "POST",
          body: bodyString,
          region: this.region,
          service: "bedrock",
          accessKeyId: this.accessKeyId as string,
          secretAccessKey: this.secretAccessKey as string,
          sessionToken: this.sessionToken,
        });

    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: bodyString,
      signal,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new ProviderHttpError(
        this.name,
        response.status,
        `Bedrock Anthropic upstream returned HTTP ${response.status}`,
      );
    }

    return parseAnthropicResponse(this.name, rawText, model);
  }
}
