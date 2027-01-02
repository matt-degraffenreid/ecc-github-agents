import fs from "node:fs";
import {
  computeErrorHash,
  type ModelTier,
  redactSecrets,
  TelemetrySummarySchema,
  type TelemetrySummaryV1,
} from "@ecc-github-agents/core";
import { EccAssetLoader } from "../assets/ecc-asset-loader.js";
import {
  BudgetExceededError,
  type FetchLike,
  GatewayClient,
} from "../client/gateway-client.js";
import {
  loadCliEnvConfig,
  parseIntRangeEnv,
  resolveRequiredGatewayUrl,
} from "../config/env.js";
import { CliError } from "../errors.js";
import {
  assertNotSymlink,
  extractModelJson,
  ProposedEditBatchSchema,
  validateAndApplyRepoEdits,
  writeJsonAtomic,
} from "../util/fs-atomic.js";

export interface RunBuildFixOptions {
  repoDir: string;
  failureLogPath: string;
  outTelemetryPath: string;
  attempt?: number;
  maxAttempts?: number;
  previousErrorHash?: string;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  agent?: string;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
}

export interface RunBuildFixResult {
  ok: boolean;
  needsHuman: boolean;
  stalled: boolean;
  reason?: string;
  errorHash: string;
  attempt: number;
  maxAttempts: number;
  modifiedFiles: string[];
  telemetry: TelemetrySummaryV1;
}

export async function runBuildFix(
  options: RunBuildFixOptions,
): Promise<RunBuildFixResult> {
  const env = options.env ?? process.env;
  const cfg = loadCliEnvConfig(env);

  assertNotSymlink(options.failureLogPath);
  let rawFailureLog: string;
  try {
    rawFailureLog = fs.readFileSync(options.failureLogPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "read failed";
    throw new CliError(
      "FILE_READ_ERROR",
      `Failed to read --failure-log: ${msg}`,
      1,
    );
  }

  const redactedLog = redactSecrets(rawFailureLog).redacted;
  const errorHash = computeErrorHash(redactedLog);

  const attempt =
    options.attempt ??
    parseIntRangeEnv(
      env.ECC_HEAL_ATTEMPT,
      1,
      1,
      100,
      "INVALID_ATTEMPT",
      "ECC_HEAL_ATTEMPT",
    );
  const maxAttempts =
    options.maxAttempts ??
    parseIntRangeEnv(
      env.ECC_MAX_HEAL_ATTEMPTS,
      3,
      1,
      100,
      "INVALID_MAX_ATTEMPTS",
      "ECC_MAX_HEAL_ATTEMPTS",
    );
  const previousErrorHash = (
    options.previousErrorHash ?? env.ECC_LAST_ERROR_HASH
  )?.trim();

  if (attempt > maxAttempts) {
    const telemetry = TelemetrySummarySchema.parse({
      runId: cfg.runId,
      totalCostUsd: 0,
      totalTokens: 0,
      routedSkills: [],
      modelsUsed: [],
      budgetExceeded: false,
      errorHash,
    });
    writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);
    return {
      ok: false,
      needsHuman: true,
      stalled: true,
      reason: "MAX_ATTEMPTS_EXCEEDED",
      errorHash,
      attempt,
      maxAttempts,
      modifiedFiles: [],
      telemetry,
    };
  }

  if (previousErrorHash && previousErrorHash === errorHash) {
    const telemetry = TelemetrySummarySchema.parse({
      runId: cfg.runId,
      totalCostUsd: 0,
      totalTokens: 0,
      routedSkills: [],
      modelsUsed: [],
      budgetExceeded: false,
      errorHash,
    });
    writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);
    return {
      ok: false,
      needsHuman: true,
      stalled: true,
      reason: "IDENTICAL_ERROR_HASH_STALL",
      errorHash,
      attempt,
      maxAttempts,
      modifiedFiles: [],
      telemetry,
    };
  }

  const assetLoader = new EccAssetLoader({
    ...(cfg.assetsDir !== undefined ? { assetsDir: cfg.assetsDir } : {}),
  });
  const agentName = options.agent ?? cfg.agent ?? "build-error-resolver";
  const tier = options.tier ?? cfg.modelTier ?? "standard";
  const agentPrompt = assetLoader.loadAgentPrompt(agentName);

  const client =
    options.gatewayClient ??
    new GatewayClient({
      baseUrl: resolveRequiredGatewayUrl(cfg),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    });

  let response;
  try {
    response = await client.complete({
      runId: cfg.runId,
      agent: agentName,
      tier,
      maxBudgetUsd: cfg.maxBudgetUsd,
      maxTokens: 16_384,
      systemPrefix: agentPrompt.content,
      messages: [
        {
          role: "user",
          content: `CI failure digest (errorHash=${errorHash}, attempt=${attempt}/${maxAttempts}):\n\n${redactedLog.slice(0, 32_000)}\n\nReturn ONLY raw valid JSON (no prose or markdown outside the JSON object) with minimal root-cause edits: { "files": [{ "path": "...", "content": "..." }] }. Never skip tests or modify protected config files.`,
        },
      ],
    });
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      const partialTelemetry = TelemetrySummarySchema.parse({
        runId: cfg.runId,
        totalCostUsd: err.partialCostUsd,
        totalTokens: 0,
        routedSkills: [],
        modelsUsed: [],
        budgetExceeded: true,
        errorHash,
      });
      writeJsonAtomic(options.outTelemetryPath, partialTelemetry, 0o600);
    }
    throw err;
  }

  const rawJson = extractModelJson(response.content);
  const parsedBatch = ProposedEditBatchSchema.safeParse(rawJson);
  if (!parsedBatch.success) {
    const issues = parsedBatch.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new CliError(
      "INVALID_MODEL_OUTPUT",
      `build-fix edit batch failed validation: ${issues}`,
      1,
    );
  }

  const modifiedFiles = validateAndApplyRepoEdits({
    repoDir: options.repoDir,
    edits: parsedBatch.data.files,
    requireTestPathsOnly: false,
  });

  const telemetry = TelemetrySummarySchema.parse({
    runId: cfg.runId,
    totalCostUsd: response.costUsd,
    totalTokens: response.usage.inputTokens + response.usage.outputTokens,
    routedSkills: [],
    modelsUsed: [response.model],
    budgetExceeded: false,
    errorHash,
  });

  writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);

  return {
    ok: true,
    needsHuman: false,
    stalled: false,
    errorHash,
    attempt,
    maxAttempts,
    modifiedFiles,
    telemetry,
  };
}
