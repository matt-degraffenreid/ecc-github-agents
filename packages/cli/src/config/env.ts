import {
  CoreValidationError,
  type ModelTier,
  normalizeModelTier,
} from "@ecc-github-agents/core";
import { CliError } from "../errors.js";

export type ContextGateMode = "enforce" | "warn";

export interface CliEnvConfig {
  gatewayUrl?: string;
  gatewayOidcToken?: string;
  devLoopbackToken?: string;
  actionsIdTokenRequestUrl?: string;
  actionsIdTokenRequestToken?: string;
  oidcAudience: string;
  isGitHubActions: boolean;
  assetsDir?: string;
  modelTier?: ModelTier;
  maxBudgetUsd: number;
  maxTurns: number;
  contextGateMode: ContextGateMode;
  runId: string;
  agent?: string;
  dimensionKey?: string;
  dimensionLabel?: string;
  allowedTools?: string;
  commitSha?: string;
  refuteMinConfidence: number;
}

const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const AGENT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const ALLOWED_READ_ONLY_TOOLS = new Set(["none", "read", "grep", "glob"]);

export function parseModelTierEnv(raw: string | undefined): ModelTier | undefined {
  if (raw === undefined) {
    return undefined;
  }
  try {
    return normalizeModelTier(raw);
  } catch (err) {
    if (err instanceof CoreValidationError) {
      throw new CliError(err.code, err.message, 1);
    }
    throw new CliError("INVALID_TIER", `Invalid ECC_MODEL_TIER "${raw}"`, 1);
  }
}

export function parsePositiveFloatEnv(
  raw: string | undefined,
  defaultValue: number,
  code: string,
  name: string,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliError(code, `${name} cannot be empty`, 1);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new CliError(code, `${name} must be a finite number > 0`, 1);
  }
  return parsed;
}

export function parseIntRangeEnv(
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
  code: string,
  name: string,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliError(code, `${name} must be an integer in ${min}..${max}`, 1);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new CliError(code, `${name} must be an integer in ${min}..${max}`, 1);
  }
  return parsed;
}

export function parseConfidenceEnv(
  raw: string | undefined,
  defaultValue = 0.8,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliError(
      "INVALID_CONFIDENCE",
      "ECC_REFUTE_MIN_CONFIDENCE cannot be empty",
      1,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0.5 || parsed > 1.0) {
    throw new CliError(
      "INVALID_CONFIDENCE",
      "ECC_REFUTE_MIN_CONFIDENCE must be a finite number in [0.5, 1.0]",
      1,
    );
  }
  return parsed;
}

export function parseContextGateModeEnv(
  raw: string | undefined,
): ContextGateMode {
  if (raw === undefined) {
    return "enforce";
  }
  const trimmed = raw.trim();
  if (trimmed === "enforce" || trimmed === "warn") {
    return trimmed;
  }
  throw new CliError(
    "INVALID_CONTEXT_MODE",
    `Invalid ECC_CONTEXT_GATE_MODE "${raw}". Expected "enforce" or "warn".`,
    1,
  );
}

export function loadCliEnvConfig(
  env: Record<string, string | undefined> = process.env,
): CliEnvConfig {
  const gatewayUrl =
    env.LLM_GATEWAY_URL !== undefined
      ? env.LLM_GATEWAY_URL
      : env.ECC_GATEWAY_URL;

  const assetsDirRaw = env.ECC_ASSETS_DIR?.trim();
  const assetsDir =
    assetsDirRaw !== undefined && assetsDirRaw.length > 0
      ? assetsDirRaw
      : undefined;

  const modelTier = parseModelTierEnv(env.ECC_MODEL_TIER);
  const maxBudgetUsd = parsePositiveFloatEnv(
    env.ECC_MAX_BUDGET_USD,
    2.5,
    "INVALID_BUDGET",
    "ECC_MAX_BUDGET_USD",
  );
  const maxTurns = parseIntRangeEnv(
    env.ECC_MAX_TURNS,
    25,
    1,
    100,
    "INVALID_MAX_TURNS",
    "ECC_MAX_TURNS",
  );
  const contextGateMode = parseContextGateModeEnv(env.ECC_CONTEXT_GATE_MODE);

  const runIdRaw = env.ECC_RUN_ID?.trim();
  const runId =
    runIdRaw !== undefined && runIdRaw.length > 0
      ? runIdRaw
      : `local-${process.pid}`;

  let agent: string | undefined;
  if (env.ECC_AGENT !== undefined) {
    const trimmed = env.ECC_AGENT.trim();
    if (trimmed.length === 0 || !AGENT_NAME_RE.test(trimmed)) {
      throw new CliError(
        "INVALID_AGENT",
        `Invalid ECC_AGENT "${env.ECC_AGENT}". Must match ${AGENT_NAME_RE.source}.`,
        1,
      );
    }
    agent = trimmed;
  }

  const dimensionKeyRaw = env.ECC_DIMENSION_KEY?.trim();
  const dimensionKey =
    dimensionKeyRaw !== undefined && dimensionKeyRaw.length > 0
      ? dimensionKeyRaw
      : undefined;

  const dimensionLabelRaw = env.ECC_DIMENSION_LABEL?.trim();
  const dimensionLabel =
    dimensionLabelRaw !== undefined && dimensionLabelRaw.length > 0
      ? dimensionLabelRaw
      : dimensionKey;

  const allowedToolsRaw = env.ECC_ALLOWED_TOOLS?.trim();
  const allowedTools =
    allowedToolsRaw !== undefined && allowedToolsRaw.length > 0
      ? allowedToolsRaw
      : undefined;

  const commitShaRaw = env.ECC_COMMIT_SHA?.trim();
  const commitSha =
    commitShaRaw !== undefined && commitShaRaw.length > 0
      ? commitShaRaw
      : undefined;

  const refuteMinConfidence = parseConfidenceEnv(
    env.ECC_REFUTE_MIN_CONFIDENCE,
    0.8,
  );

  const oidcAudienceRaw = env.ECC_OIDC_AUDIENCE?.trim();
  const oidcAudience =
    oidcAudienceRaw !== undefined && oidcAudienceRaw.length > 0
      ? oidcAudienceRaw
      : "ecc-llm-gateway";

  return {
    ...(gatewayUrl !== undefined ? { gatewayUrl } : {}),
    ...(env.LLM_GATEWAY_OIDC_TOKEN !== undefined
      ? { gatewayOidcToken: env.LLM_GATEWAY_OIDC_TOKEN }
      : {}),
    ...(env.ECC_DEV_LOOPBACK_TOKEN !== undefined
      ? { devLoopbackToken: env.ECC_DEV_LOOPBACK_TOKEN }
      : {}),
    ...(env.ACTIONS_ID_TOKEN_REQUEST_URL !== undefined
      ? { actionsIdTokenRequestUrl: env.ACTIONS_ID_TOKEN_REQUEST_URL }
      : {}),
    ...(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN !== undefined
      ? { actionsIdTokenRequestToken: env.ACTIONS_ID_TOKEN_REQUEST_TOKEN }
      : {}),
    oidcAudience,
    isGitHubActions: env.GITHUB_ACTIONS === "true",
    ...(assetsDir !== undefined ? { assetsDir } : {}),
    ...(modelTier !== undefined ? { modelTier } : {}),
    maxBudgetUsd,
    maxTurns,
    contextGateMode,
    runId,
    ...(agent !== undefined ? { agent } : {}),
    ...(dimensionKey !== undefined ? { dimensionKey } : {}),
    ...(dimensionLabel !== undefined ? { dimensionLabel } : {}),
    ...(allowedTools !== undefined ? { allowedTools } : {}),
    ...(commitSha !== undefined ? { commitSha } : {}),
    refuteMinConfidence,
  };
}

export function assertNoToolsAllowed(
  allowedTools: string | undefined,
  subcommand: string,
): void {
  if (allowedTools === undefined || allowedTools === "NONE") {
    return;
  }
  throw new CliError(
    "FORBIDDEN_TOOLS",
    `Subcommand "${subcommand}" forbids tool execution (ECC_ALLOWED_TOOLS must be unset or "NONE", got "${allowedTools}")`,
    1,
  );
}

export function assertReadOnlyToolsOnly(
  allowedTools: string | undefined,
  subcommand: string,
): void {
  if (allowedTools === undefined || allowedTools === "NONE") {
    return;
  }
  const tokens = allowedTools.split(",").map((t) => t.trim().toLowerCase());
  const hasDisallowed =
    tokens.length === 0 ||
    tokens.some((tok) => tok.length === 0 || !ALLOWED_READ_ONLY_TOOLS.has(tok));
  if (hasDisallowed) {
    throw new CliError(
      "FORBIDDEN_TOOLS",
      `Subcommand "${subcommand}" only allows read-only tools (NONE, Read, Grep, Glob); got "${allowedTools}"`,
      1,
    );
  }
}

export function validateCommitSha(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!COMMIT_SHA_RE.test(trimmed)) {
    throw new CliError(
      "INVALID_COMMIT_SHA",
      `Expected 40-char lowercase hex commit SHA via --commit-sha or ECC_COMMIT_SHA`,
      1,
    );
  }
  return trimmed;
}

export function resolveRequiredGatewayUrl(config: CliEnvConfig): string {
  const trimmed = config.gatewayUrl?.trim() ?? "";
  if (trimmed.length === 0) {
    throw new CliError(
      "MISSING_GATEWAY_URL",
      "LLM_GATEWAY_URL is required for LLM-backed subcommands",
      1,
    );
  }
  return trimmed;
}
