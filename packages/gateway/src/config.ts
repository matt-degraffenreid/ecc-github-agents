import {
  CoreLogLevelSchema,
  type CoreLogLevel,
  ProviderNameSchema,
  type ProviderName,
} from "@ecc-github-agents/core";
import {
  assertHttpsOrLoopbackUrl,
  GatewayConfigError,
  isLoopbackHost,
  loadProviderSpecificConfig,
  parseNonEmptyOptional,
  type ProviderModelsConfig,
  type ProviderSpecificConfig,
  type VertexAuthMode,
} from "./config-providers.js";

export {
  assertHttpsOrLoopbackUrl,
  GatewayConfigError,
  isLoopbackHost,
  type ProviderModelsConfig,
  type ProviderSpecificConfig,
  type VertexAuthMode,
};

export type AuthMode = "oidc" | "dev-loopback";

export interface GatewayConfig extends ProviderSpecificConfig {
  readonly host: string;
  readonly port: number;
  readonly authMode: AuthMode;
  readonly oidcIssuer: string;
  readonly oidcJwksUrl: string;
  readonly oidcAudience: string;
  readonly oidcClockToleranceSeconds: number;
  readonly allowedRepos: readonly string[];
  readonly allowedWorkflows: readonly string[];
  readonly devToken?: string;
  readonly provider: ProviderName;
  readonly promptCacheEnabled: boolean;
  readonly dailyUsdCap: number;
  readonly prUsdCap: number;
  readonly maxStepUsd?: number;
  readonly ledgerPath: string;
  readonly ledgerMaxBytes: number;
  readonly rpmLimit: number;
  readonly maxBodyBytes: number;
  readonly upstreamTimeoutMs: number;
  readonly trustedProxyHops: number;
  readonly logLevel: CoreLogLevel;
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function parseStrictInt(
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
  errorCode: string,
  name: string,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new GatewayConfigError(
      errorCode,
      `${name} must be an integer in [${min}, ${max}]`,
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new GatewayConfigError(
      errorCode,
      `${name} must be an integer in [${min}, ${max}]`,
    );
  }
  return value;
}

function parseStrictPositiveFloat(
  raw: string | undefined,
  defaultValue: number,
  errorCode: string,
  name: string,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new GatewayConfigError(errorCode, `${name} cannot be empty`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    throw new GatewayConfigError(
      errorCode,
      `${name} must be a finite positive number`,
    );
  }
  return value;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseBooleanFlag(
  raw: string | undefined,
  defaultValue: boolean,
): boolean {
  if (raw === undefined) {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  return defaultValue;
}

/**
 * Loads and validates all gateway configuration from environment variables.
 * Strictly fail-closed on missing/invalid security or provider settings.
 */
export function loadGatewayConfig(
  env: Record<string, string | undefined> = process.env,
): GatewayConfig {
  const host = parseNonEmptyOptional(
    env.GATEWAY_HOST,
    "127.0.0.1",
    "INVALID_HOST",
    "GATEWAY_HOST",
  );

  const port =
    env.GATEWAY_PORT !== undefined
      ? parseStrictInt(
          env.GATEWAY_PORT,
          8787,
          0,
          65535,
          "INVALID_PORT",
          "GATEWAY_PORT",
        )
      : parseStrictInt(
          env.PORT,
          8787,
          1,
          65535,
          "INVALID_PORT",
          "PORT",
        );

  const rawAuthMode = env.GATEWAY_AUTH_MODE ?? "oidc";
  if (rawAuthMode !== "oidc" && rawAuthMode !== "dev-loopback") {
    throw new GatewayConfigError(
      "INVALID_AUTH_MODE",
      `GATEWAY_AUTH_MODE must be "oidc" or "dev-loopback"`,
    );
  }
  const authMode: AuthMode = rawAuthMode;

  const oidcClockToleranceSeconds = parseStrictInt(
    env.GATEWAY_OIDC_CLOCK_TOLERANCE_SECONDS,
    30,
    0,
    30,
    "INVALID_OIDC_CONFIG",
    "GATEWAY_OIDC_CLOCK_TOLERANCE_SECONDS",
  );

  let oidcIssuer = "https://token.actions.githubusercontent.com";
  let oidcJwksUrl = "https://token.actions.githubusercontent.com/.well-known/jwks";
  let oidcAudience = "ecc-llm-gateway";
  let allowedRepos: string[] = [];
  let allowedWorkflows: string[] = [];
  let devToken: string | undefined;

  if (authMode === "oidc") {
    const rawIssuer = parseNonEmptyOptional(
      env.GATEWAY_OIDC_ISSUER,
      oidcIssuer,
      "INVALID_OIDC_CONFIG",
      "GATEWAY_OIDC_ISSUER",
    );
    const rawJwksUrl = parseNonEmptyOptional(
      env.GATEWAY_OIDC_JWKS_URL,
      oidcJwksUrl,
      "INVALID_OIDC_CONFIG",
      "GATEWAY_OIDC_JWKS_URL",
    );
    oidcIssuer = assertHttpsOrLoopbackUrl(
      rawIssuer,
      "INSECURE_OIDC_URL",
      "GATEWAY_OIDC_ISSUER",
    );
    oidcJwksUrl = assertHttpsOrLoopbackUrl(
      rawJwksUrl,
      "INSECURE_OIDC_URL",
      "GATEWAY_OIDC_JWKS_URL",
    );
    oidcAudience = parseNonEmptyOptional(
      env.GATEWAY_OIDC_AUDIENCE,
      oidcAudience,
      "INVALID_OIDC_CONFIG",
      "GATEWAY_OIDC_AUDIENCE",
    );

    if (env.GATEWAY_ALLOWED_REPOS === undefined) {
      throw new GatewayConfigError(
        "MISSING_REPO_ALLOWLIST",
        "GATEWAY_ALLOWED_REPOS is required in oidc mode",
      );
    }
    allowedRepos = parseCommaList(env.GATEWAY_ALLOWED_REPOS);
    if (allowedRepos.length === 0) {
      throw new GatewayConfigError(
        "MISSING_REPO_ALLOWLIST",
        "GATEWAY_ALLOWED_REPOS must contain at least one owner/repo entry",
      );
    }
    for (const repo of allowedRepos) {
      if (!REPO_PATTERN.test(repo)) {
        throw new GatewayConfigError(
          "MISSING_REPO_ALLOWLIST",
          `Invalid repository entry "${repo}" in GATEWAY_ALLOWED_REPOS`,
        );
      }
    }

    if (env.GATEWAY_ALLOWED_WORKFLOWS !== undefined) {
      allowedWorkflows = parseCommaList(env.GATEWAY_ALLOWED_WORKFLOWS);
      if (allowedWorkflows.length === 0) {
        throw new GatewayConfigError(
          "INVALID_WORKFLOW_ALLOWLIST",
          "GATEWAY_ALLOWED_WORKFLOWS cannot be empty or whitespace-only when set",
        );
      }
    }
  } else {
    if (env.GITHUB_ACTIONS === "true") {
      throw new GatewayConfigError(
        "UNSAFE_DEV_LOOPBACK",
        "dev-loopback auth mode is forbidden when GITHUB_ACTIONS=true",
      );
    }
    if (env.NODE_ENV === "production") {
      throw new GatewayConfigError(
        "UNSAFE_DEV_LOOPBACK",
        "dev-loopback auth mode is forbidden when NODE_ENV=production",
      );
    }
    if (!isLoopbackHost(host)) {
      throw new GatewayConfigError(
        "UNSAFE_DEV_LOOPBACK",
        "dev-loopback auth mode requires a loopback GATEWAY_HOST (127.0.0.1, ::1, or localhost)",
      );
    }
    const candidateToken = env.GATEWAY_DEV_TOKEN;
    if (
      typeof candidateToken !== "string" ||
      candidateToken.trim().length < 32
    ) {
      throw new GatewayConfigError(
        "UNSAFE_DEV_LOOPBACK",
        "dev-loopback auth mode requires GATEWAY_DEV_TOKEN of at least 32 characters",
      );
    }
    devToken = candidateToken;

    if (env.GATEWAY_ALLOWED_REPOS !== undefined) {
      allowedRepos = parseCommaList(env.GATEWAY_ALLOWED_REPOS);
    }
  }

  const rawProvider = env.GATEWAY_PROVIDER ?? "anthropic";
  const parsedProvider = ProviderNameSchema.safeParse(rawProvider);
  if (!parsedProvider.success) {
    throw new GatewayConfigError(
      "INVALID_PROVIDER",
      `Unsupported GATEWAY_PROVIDER "${rawProvider}"`,
    );
  }
  const provider: ProviderName = parsedProvider.data;

  const dailyUsdCap = parseStrictPositiveFloat(
    env.GATEWAY_DAILY_USD_CAP,
    250,
    "INVALID_CAP",
    "GATEWAY_DAILY_USD_CAP",
  );

  const prUsdCap = parseStrictPositiveFloat(
    env.GATEWAY_PR_USD_CAP,
    12,
    "INVALID_CAP",
    "GATEWAY_PR_USD_CAP",
  );

  let maxStepUsd: number | undefined;
  if (env.GATEWAY_MAX_STEP_USD !== undefined) {
    maxStepUsd = parseStrictPositiveFloat(
      env.GATEWAY_MAX_STEP_USD,
      0,
      "INVALID_CAP",
      "GATEWAY_MAX_STEP_USD",
    );
  }

  const ledgerPath = parseNonEmptyOptional(
    env.GATEWAY_LEDGER_PATH,
    "./.ecc-ledger/usage.jsonl",
    "INVALID_LEDGER_PATH",
    "GATEWAY_LEDGER_PATH",
  );

  const ledgerMaxBytes = parseStrictInt(
    env.GATEWAY_LEDGER_MAX_BYTES,
    52_428_800,
    1024,
    1_073_741_824,
    "INVALID_LEDGER_MAX_BYTES",
    "GATEWAY_LEDGER_MAX_BYTES",
  );

  const rpmLimit = parseStrictInt(
    env.GATEWAY_RPM_LIMIT,
    120,
    1,
    100_000,
    "INVALID_RPM",
    "GATEWAY_RPM_LIMIT",
  );

  const maxBodyBytes = parseStrictInt(
    env.GATEWAY_MAX_BODY_BYTES,
    524_288,
    1024,
    10_485_760,
    "INVALID_MAX_BODY_BYTES",
    "GATEWAY_MAX_BODY_BYTES",
  );

  const upstreamTimeoutMs = parseStrictInt(
    env.GATEWAY_UPSTREAM_TIMEOUT_MS,
    90_000,
    100,
    300_000,
    "INVALID_TIMEOUT",
    "GATEWAY_UPSTREAM_TIMEOUT_MS",
  );

  const trustedProxyHops = parseStrictInt(
    env.GATEWAY_TRUSTED_PROXY_HOPS,
    0,
    0,
    10,
    "INVALID_TRUSTED_PROXY_HOPS",
    "GATEWAY_TRUSTED_PROXY_HOPS",
  );

  const promptCacheEnabled = parseBooleanFlag(
    env.GATEWAY_PROMPT_CACHE_ENABLED,
    true,
  );

  let logLevel: CoreLogLevel = "info";
  if (env.GATEWAY_LOG_LEVEL !== undefined) {
    const parsedLevel = CoreLogLevelSchema.safeParse(
      env.GATEWAY_LOG_LEVEL.trim(),
    );
    if (parsedLevel.success) {
      logLevel = parsedLevel.data;
    }
  }

  const providerConfig = loadProviderSpecificConfig(provider, env);

  return {
    host,
    port,
    authMode,
    oidcIssuer,
    oidcJwksUrl,
    oidcAudience,
    oidcClockToleranceSeconds,
    allowedRepos,
    allowedWorkflows,
    devToken,
    provider,
    promptCacheEnabled,
    dailyUsdCap,
    prUsdCap,
    maxStepUsd,
    ledgerPath,
    ledgerMaxBytes,
    rpmLimit,
    maxBodyBytes,
    upstreamTimeoutMs,
    trustedProxyHops,
    logLevel,
    ...providerConfig,
  };
}
