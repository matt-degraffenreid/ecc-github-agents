import {
  GatewayRequestSchema,
  type GatewayRequestV1,
  GatewayResponseSchema,
  type GatewayResponseV1,
  redactSecrets,
} from "@ecc-github-agents/core";
import { loadCliEnvConfig } from "../config/env.js";
import { CliError } from "../errors.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const MAX_TIMEOUT_MS = 120_000;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

export type FetchLike = typeof fetch;

export class GatewayHttpError extends CliError {
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(code, redactSecrets(message).redacted, 1);
    this.name = "GatewayHttpError";
    this.status = status;
  }
}

export class BudgetExceededError extends GatewayHttpError {
  readonly partialCostUsd: number;
  readonly budgetScope?: string;
  readonly limitUsd?: number;

  constructor(
    message: string,
    partialCostUsd = 0,
    budgetScope?: string,
    limitUsd?: number,
  ) {
    super(402, "BUDGET_EXCEEDED", message);
    this.name = "BudgetExceededError";
    this.partialCostUsd = partialCostUsd;
    if (budgetScope !== undefined) {
      this.budgetScope = budgetScope;
    }
    if (limitUsd !== undefined) {
      this.limitUsd = limitUsd;
    }
  }
}

interface ParsedGatewayErrorBody {
  code?: string;
  message?: string;
  spentUsd?: number;
  scope?: string;
  capUsd?: number;
}

function parseNonNegFinite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function parseGatewayErrorBody(raw: unknown): ParsedGatewayErrorBody {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const out: ParsedGatewayErrorBody = {};

  if (typeof obj.error === "object" && obj.error !== null && !Array.isArray(obj.error)) {
    const nested = obj.error as Record<string, unknown>;
    if (typeof nested.code === "string" && nested.code.trim().length > 0) {
      out.code = nested.code.trim();
    }
    if (typeof nested.message === "string" && nested.message.trim().length > 0) {
      out.message = nested.message.trim();
    }
  } else if (typeof obj.error === "string" && obj.error.trim().length > 0) {
    out.code = obj.error.trim();
  }

  if (out.message === undefined && typeof obj.message === "string" && obj.message.trim().length > 0) {
    out.message = obj.message.trim();
  }

  if (typeof obj.budget === "object" && obj.budget !== null && !Array.isArray(obj.budget)) {
    const budget = obj.budget as Record<string, unknown>;
    const spent = parseNonNegFinite(budget.spentUsd);
    if (spent !== undefined) {
      out.spentUsd = spent;
    }
    if (typeof budget.scope === "string" && budget.scope.trim().length > 0) {
      out.scope = budget.scope.trim();
    }
    const cap = parseNonNegFinite(budget.capUsd) ?? parseNonNegFinite(budget.limitUsd);
    if (cap !== undefined) {
      out.capUsd = cap;
    }
  }

  if (out.spentUsd === undefined) {
    const flatCost = parseNonNegFinite(obj.costUsd);
    if (flatCost !== undefined) {
      out.spentUsd = flatCost;
    }
  }

  return out;
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return LOOPBACK_HOSTS.has(normalized);
}

/**
 * Enforces HTTPS for all non-loopback gateway and OIDC endpoints so bearer
 * tokens never traverse plaintext networks.
 */
export function assertSafeGatewayUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CliError(
      "INSECURE_GATEWAY_URL",
      `Invalid gateway URL "${redactSecrets(rawUrl).redacted}"`,
      1,
    );
  }

  if (parsed.protocol === "https:") {
    return parsed;
  }
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    return parsed;
  }

  throw new CliError(
    "INSECURE_GATEWAY_URL",
    `Refusing non-HTTPS gateway URL for host "${parsed.hostname}" (only https:// or loopback http:// is permitted)`,
    1,
  );
}

export async function fetchGitHubOidcToken(
  requestUrl: string,
  requestToken: string,
  audience = "ecc-llm-gateway",
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<string> {
  const url = assertSafeGatewayUrl(requestUrl);
  url.searchParams.set("audience", audience);

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${requestToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "network error";
    throw new CliError(
      "OIDC_TOKEN_ERROR",
      `Failed to fetch GitHub OIDC token: ${redactSecrets(msg).redacted}`,
      1,
    );
  }

  if (!response.ok) {
    throw new CliError(
      "OIDC_TOKEN_ERROR",
      `GitHub OIDC token endpoint returned HTTP ${response.status}`,
      1,
    );
  }

  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    throw new CliError(
      "OIDC_TOKEN_ERROR",
      "GitHub OIDC endpoint returned malformed JSON",
      1,
    );
  }

  const value =
    typeof body === "object" &&
    body !== null &&
    typeof (body as { value?: unknown }).value === "string"
      ? (body as { value: string }).value.trim()
      : "";

  if (value.length === 0) {
    throw new CliError(
      "OIDC_TOKEN_ERROR",
      "GitHub OIDC response missing non-empty token value",
      1,
    );
  }

  return value;
}

export interface GatewayClientOptions {
  baseUrl: string;
  token?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetchImpl?: FetchLike;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class GatewayClient {
  readonly baseUrl: string;
  readonly parsedUrl: URL;
  private readonly explicitToken?: string;
  private readonly env: Record<string, string | undefined>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: GatewayClientOptions) {
    this.parsedUrl = assertSafeGatewayUrl(options.baseUrl);
    this.baseUrl = this.parsedUrl.toString().replace(/\/+$/, "");
    if (options.token !== undefined) {
      this.explicitToken = options.token;
    }
    this.env = options.env ?? process.env;
    const requestedTimeout = options.timeoutMs ?? MAX_TIMEOUT_MS;
    this.timeoutMs = Math.max(100, Math.min(MAX_TIMEOUT_MS, requestedTimeout));
    this.maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 2));
    this.retryDelayMs = Math.max(10, Math.min(2000, options.retryDelayMs ?? 150));
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async resolveAuthToken(): Promise<string> {
    if (this.explicitToken !== undefined) {
      const trimmed = this.explicitToken.trim();
      if (trimmed.length === 0) {
        throw new CliError(
          "MISSING_AUTH_TOKEN",
          "Gateway auth token cannot be empty",
          1,
        );
      }
      return trimmed;
    }

    const cfg = loadCliEnvConfig(this.env);

    if (cfg.gatewayOidcToken !== undefined) {
      const trimmed = cfg.gatewayOidcToken.trim();
      if (trimmed.length === 0) {
        throw new CliError(
          "MISSING_AUTH_TOKEN",
          "LLM_GATEWAY_OIDC_TOKEN cannot be empty",
          1,
        );
      }
      return trimmed;
    }

    const oidcUrl = cfg.actionsIdTokenRequestUrl?.trim() ?? "";
    const oidcReqToken = cfg.actionsIdTokenRequestToken?.trim() ?? "";
    if (oidcUrl.length > 0 && oidcReqToken.length > 0) {
      return fetchGitHubOidcToken(
        oidcUrl,
        oidcReqToken,
        cfg.oidcAudience,
        this.fetchImpl,
        Math.min(this.timeoutMs, 15_000),
      );
    }

    const devToken = cfg.devLoopbackToken?.trim() ?? "";
    if (devToken.length > 0) {
      if (cfg.isGitHubActions || !isLoopbackHostname(this.parsedUrl.hostname)) {
        throw new CliError(
          "UNSAFE_DEV_LOOPBACK_TOKEN",
          "ECC_DEV_LOOPBACK_TOKEN is forbidden inside GITHUB_ACTIONS or for non-loopback hosts",
          1,
        );
      }
      return devToken;
    }

    throw new CliError(
      "MISSING_AUTH_TOKEN",
      "LLM_GATEWAY_OIDC_TOKEN (or GitHub Actions OIDC env vars) is required; raw provider API keys are never accepted",
      1,
    );
  }

  async complete(request: GatewayRequestV1): Promise<GatewayResponseV1> {
    const validatedReq = GatewayRequestSchema.parse(request);
    const token = await this.resolveAuthToken();
    const endpoint = `${this.baseUrl}/v1/complete`;

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      if (attempt > 0) {
        const delay = Math.min(2000, this.retryDelayMs * 2 ** (attempt - 1));
        await sleep(delay);
      }

      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(validatedReq),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "network error";
        lastError = new GatewayHttpError(
          503,
          "GATEWAY_NETWORK_ERROR",
          `Gateway request failed: ${msg}`,
        );
        if (attempt < this.maxRetries) {
          continue;
        }
        throw lastError;
      }

      if (response.status === 402) {
        let partialCost = 0;
        let detail = "Budget exceeded";
        let scope: string | undefined;
        let capUsd: number | undefined;
        try {
          const parsedErr = parseGatewayErrorBody(await response.json());
          if (parsedErr.message) {
            detail = parsedErr.message;
          } else if (parsedErr.code) {
            detail = parsedErr.code;
          }
          if (parsedErr.spentUsd !== undefined) {
            partialCost = parsedErr.spentUsd;
          }
          scope = parsedErr.scope;
          capUsd = parsedErr.capUsd;
          if (scope && !detail.includes(scope)) {
            detail = `${detail} (${scope} cap)`;
          }
        } catch {
          // Non-JSON 402 response
        }
        throw new BudgetExceededError(detail, partialCost, scope, capUsd);
      }

      if (RETRYABLE_STATUSES.has(response.status)) {
        lastError = new GatewayHttpError(
          response.status,
          "GATEWAY_UPSTREAM_ERROR",
          `Gateway returned retryable HTTP ${response.status}`,
        );
        if (attempt < this.maxRetries) {
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        let errMessage = `Gateway returned HTTP ${response.status}`;
        let errCode = "GATEWAY_HTTP_ERROR";
        try {
          const parsedErr = parseGatewayErrorBody(await response.json());
          if (parsedErr.code) {
            errCode = parsedErr.code;
          }
          if (parsedErr.message) {
            errMessage = parsedErr.message;
          }
        } catch {
          // Keep status message
        }
        throw new GatewayHttpError(response.status, errCode, errMessage);
      }

      let rawBody: unknown;
      try {
        rawBody = (await response.json()) as unknown;
      } catch {
        throw new GatewayHttpError(
          502,
          "INVALID_GATEWAY_RESPONSE",
          "Gateway returned malformed JSON response",
        );
      }

      const parsed = GatewayResponseSchema.safeParse(rawBody);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
          .join("; ");
        throw new GatewayHttpError(
          502,
          "INVALID_GATEWAY_RESPONSE",
          `Gateway response failed schema validation: ${issues}`,
        );
      }

      return parsed.data;
    }

    throw (
      lastError ??
      new GatewayHttpError(503, "GATEWAY_NETWORK_ERROR", "Gateway request failed")
    );
  }
}
