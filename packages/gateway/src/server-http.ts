import type { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import {
  computeReceiptDigest,
  type ModelTier,
  type ProviderName,
  type StateStoreLedgerRowV1,
  type TelemetryReceiptV1,
} from "@ecc-github-agents/core";
import type {
  AuthenticatedCaller,
  OidcVerifier,
} from "./auth/oidc-verifier.js";
import type { BudgetEnforcer, RateLimiter } from "./budget/rate-and-budget.js";
import type { GatewayConfig } from "./config.js";
import type { LedgerStore } from "./ledger/jsonl-ledger.js";
import {
  InvalidUpstreamResponseError,
  ProviderHttpError,
  UpstreamTimeoutError,
  type ProviderAdapter,
} from "./providers/index.js";

export const DEFAULT_SECURITY_HEADERS: Readonly<Record<string, string>> =
  Object.freeze({
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "cache-control": "no-store",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  });

export interface GatewayRequestContext {
  readonly config: GatewayConfig;
  readonly ledger: LedgerStore;
  readonly rateLimiter: RateLimiter;
  readonly callerRateLimiter: RateLimiter;
  readonly budgetEnforcer: BudgetEnforcer;
  readonly verifier: OidcVerifier;
  readonly provider: ProviderAdapter;
  readonly retryMaxAttempts: number;
  readonly retryBaseDelayMs: number;
  readonly now: () => Date;
  readonly ensureHydrated: () => Promise<void>;
  readonly logHttpOutcome: (
    statusCode: number,
    fields: Record<string, unknown>,
  ) => void;
}

export class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds maximum allowed size");
    this.name = "PayloadTooLargeError";
  }
}

export function roundUsd(value: number): number {
  return Math.round(Math.max(0, value) * 1_000_000) / 1_000_000;
}

/**
 * Pre-auth rate limit key strictly bound to client IP so unauthenticated callers
 * cannot bypass rate limits or evict buckets by varying Authorization headers.
 * When `trustedProxyHops > 0`, extracts the rightmost untrusted client IP from
 * `X-Forwarded-For` (`tokens[tokens.length - trustedProxyHops]`) after `net.isIP`
 * validation, falling back deterministically to the socket remote address.
 */
export function derivePreAuthRateLimitKey(
  req: IncomingMessage,
  trustedProxyHops = 0,
): string {
  const fallbackIp = req.socket?.remoteAddress ?? "unknown";
  if (trustedProxyHops <= 0 || !Number.isInteger(trustedProxyHops)) {
    return `ip:${fallbackIp}`;
  }
  const rawXff = req.headers?.["x-forwarded-for"];
  if (rawXff === undefined) {
    return `ip:${fallbackIp}`;
  }
  const headerValue = Array.isArray(rawXff) ? rawXff.join(",") : rawXff;
  if (typeof headerValue !== "string") {
    return `ip:${fallbackIp}`;
  }
  const tokens = headerValue
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (tokens.length < trustedProxyHops) {
    return `ip:${fallbackIp}`;
  }
  const candidate = tokens[tokens.length - trustedProxyHops];
  if (candidate !== undefined && net.isIP(candidate) !== 0) {
    return `ip:${candidate}`;
  }
  return `ip:${fallbackIp}`;
}

/**
 * Post-auth caller-scoped rate limit key applied after OIDC/token verification.
 */
export function deriveCallerRateLimitKey(caller: AuthenticatedCaller): string {
  return `caller:${caller.repository}:${caller.workflowRef ?? caller.subject ?? caller.authMode}`;
}

export function parseJsonMediaType(headerValue: string | undefined): string {
  if (typeof headerValue !== "string") {
    return "";
  }
  return headerValue.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.pause();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const onError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

export function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
  onFinish?: () => void,
): void {
  if (res.writableEnded) {
    return;
  }
  const serialized = JSON.stringify(body);
  const headers: Record<string, string> = {
    ...DEFAULT_SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(serialized, "utf8")),
    ...extraHeaders,
  };
  res.writeHead(statusCode, headers);
  if (onFinish) {
    res.end(serialized, onFinish);
  } else {
    res.end(serialized);
  }
}

export function buildSignedReceipt(params: {
  requestId: string;
  runId: string;
  repository: string;
  tier: ModelTier;
  costUsd: number;
  timestamp: string;
}): TelemetryReceiptV1 {
  return {
    ...params,
    digestSha256: computeReceiptDigest(params),
  };
}

export function buildLedgerRow(params: {
  timestamp: string;
  requestId: string;
  runId: string;
  repository: string;
  agent: string;
  tier: ModelTier;
  provider: ProviderName;
  model: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  redactionCount?: number;
  status: StateStoreLedgerRowV1["status"];
}): StateStoreLedgerRowV1 {
  return {
    schemaVersion: "ecc.state-store.v1",
    recordType: "llm_completion",
    timestamp: params.timestamp,
    requestId: params.requestId,
    runId: params.runId,
    repository: params.repository,
    agent: params.agent,
    tier: params.tier,
    provider: params.provider,
    model: params.model,
    inputTokens: params.inputTokens ?? 0,
    cachedInputTokens: params.cachedInputTokens ?? 0,
    outputTokens: params.outputTokens ?? 0,
    costUsd: params.costUsd ?? 0,
    redactionCount: params.redactionCount ?? 0,
    status: params.status,
  };
}

export interface ClassifiedUpstreamError {
  readonly statusCode: number;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly ledgerStatus: StateStoreLedgerRowV1["status"];
}

export function classifyUpstreamError(err: unknown): ClassifiedUpstreamError {
  if (err instanceof InvalidUpstreamResponseError) {
    return {
      statusCode: 502,
      errorCode: "INVALID_UPSTREAM_RESPONSE",
      errorMessage: "Upstream provider returned an invalid response",
      ledgerStatus: "upstream_error",
    };
  }
  if (err instanceof UpstreamTimeoutError) {
    return {
      statusCode: 504,
      errorCode: "UPSTREAM_TIMEOUT",
      errorMessage: "Upstream provider request timed out",
      ledgerStatus: "upstream_error",
    };
  }
  if (err instanceof ProviderHttpError) {
    if (err.statusCode === 402) {
      return {
        statusCode: 402,
        errorCode: "BUDGET_EXCEEDED",
        errorMessage: "Upstream provider reported budget limit exceeded",
        ledgerStatus: "budget_exceeded",
      };
    }
    if (err.retryable) {
      return {
        statusCode: 502,
        errorCode: "UPSTREAM_EXHAUSTED",
        errorMessage: "Upstream provider failed after maximum retries",
        ledgerStatus: "upstream_error",
      };
    }
    return {
      statusCode: 502,
      errorCode: "UPSTREAM_ERROR",
      errorMessage: "Upstream provider rejected the request",
      ledgerStatus: "upstream_error",
    };
  }
  return {
    statusCode: 502,
    errorCode: "UPSTREAM_ERROR",
    errorMessage: "Upstream provider request failed",
    ledgerStatus: "upstream_error",
  };
}
