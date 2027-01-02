import fs from "node:fs";
import {
  type ModelTier,
  RedManifestSchema,
  type RedManifestV1,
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
import { loadCliEnvConfig, resolveRequiredGatewayUrl } from "../config/env.js";
import {
  ContextGate,
  ContextGateExceededError,
} from "../context/context-gate.js";
import { CliError } from "../errors.js";
import {
  assertNotSymlink,
  extractModelJson,
  loadReferencedRepoFiles,
  ProposedEditBatchSchema,
  runTestCommand,
  validateAndApplyRepoEdits,
  writeJsonAtomic,
} from "../util/fs-atomic.js";

export interface RunTddRedOptions {
  repoDir: string;
  specPath: string;
  outManifestPath: string;
  outTelemetryPath: string;
  testCommand?: string;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  agent?: string;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
  maxContextTokens?: number;
}

export interface RunTddRedResult {
  manifest: RedManifestV1;
  telemetry: TelemetrySummaryV1;
  redExitCode?: number;
}

function readSpecText(specPath: string): string {
  assertNotSymlink(specPath);
  try {
    return fs.readFileSync(specPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "read failed";
    throw new CliError("FILE_READ_ERROR", `Failed to read --spec: ${msg}`, 1);
  }
}

export async function runTddRed(
  options: RunTddRedOptions,
): Promise<RunTddRedResult> {
  const cfg = loadCliEnvConfig(options.env);
  const specText = readSpecText(options.specPath);

  const assetLoader = new EccAssetLoader({
    ...(cfg.assetsDir !== undefined ? { assetsDir: cfg.assetsDir } : {}),
  });
  const agentName = options.agent ?? cfg.agent ?? "tdd-guide";
  const tier = options.tier ?? cfg.modelTier ?? "standard";
  const agentPrompt = assetLoader.loadAgentPrompt(agentName);

  const gate = new ContextGate({
    mode: cfg.contextGateMode,
    maxTokens: options.maxContextTokens ?? 32_000,
  });

  const referencedFiles = loadReferencedRepoFiles(options.repoDir, specText);
  let evaluated: ReturnType<ContextGate["evaluate"]>;
  try {
    evaluated = gate.evaluate([
      { id: "prompt", content: agentPrompt.content, priority: "high" },
      {
        id: "spec",
        content: redactSecrets(specText).redacted,
        priority: "high",
      },
      ...(referencedFiles.length > 0
        ? [{ id: "target-files", content: referencedFiles, priority: "medium" as const }]
        : []),
    ]);
  } catch (err) {
    if (err instanceof ContextGateExceededError) {
      const checkpoint = TelemetrySummarySchema.parse({
        runId: cfg.runId,
        totalCostUsd: 0,
        totalTokens: err.rawTokens,
        routedSkills: [],
        modelsUsed: [],
        budgetExceeded: false,
      });
      writeJsonAtomic(options.outTelemetryPath, checkpoint, 0o600);
    }
    throw err;
  }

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
      systemPrefix: evaluated.segments[0]?.content ?? agentPrompt.content,
      messages: [
        {
          role: "user",
          content: `${evaluated.segments.slice(1).map((s) => s.content).join("\n\n")}\n\nGenerate concise, failing RED-phase test files ONLY. Return ONLY raw valid JSON (no prose or markdown outside the JSON object) with shape: { "files": [{ "path": "...", "content": "..." }], "planTasks": [{ "task": "...", "testFile": "..." }] }.`,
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
      `tdd-red edit batch failed validation: ${issues}`,
      1,
    );
  }

  const writtenFiles = validateAndApplyRepoEdits({
    repoDir: options.repoDir,
    edits: parsedBatch.data.files,
    requireTestPathsOnly: true,
  });

  let redExitCode: number | undefined;
  const testCommand = options.testCommand?.trim();
  if (testCommand && testCommand.length > 0) {
    redExitCode = runTestCommand(
      options.repoDir,
      testCommand,
      writtenFiles,
      "RED_TEST_EXEC_ERROR",
    );
    if (redExitCode === 0) {
      throw new CliError(
        "RED_TEST_PASSED",
        "Anti-Green-Fake gate tripped: RED tests exited 0 (must fail before implementation)",
        1,
      );
    }
  }

  const planTasks =
    parsedBatch.data.planTasks && parsedBatch.data.planTasks.length > 0
      ? parsedBatch.data.planTasks
      : writtenFiles.map((tf) => ({
          task: `Verify failing requirement covered by ${tf}`,
          testFile: tf,
        }));

  const manifest = RedManifestSchema.parse({
    testFiles: writtenFiles,
    planTasks,
  });

  const telemetry = TelemetrySummarySchema.parse({
    runId: cfg.runId,
    totalCostUsd: response.costUsd,
    totalTokens: response.usage.inputTokens + response.usage.outputTokens,
    routedSkills: [],
    modelsUsed: [response.model],
    budgetExceeded: false,
  });

  writeJsonAtomic(options.outManifestPath, manifest, 0o600);
  writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);

  return {
    manifest,
    telemetry,
    ...(redExitCode !== undefined ? { redExitCode } : {}),
  };
}
