import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  type ModelTier,
  PathGuardError,
  RedManifestSchema,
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
  assertSafeSafeTestRelPath,
  extractModelJson,
  loadReferencedRepoFiles,
  normalizeRelPosix,
  ProposedEditBatchSchema,
  readJsonFile,
  runTestCommand,
  TEST_FILE_PATH_RE,
  validateAndApplyRepoEdits,
  writeJsonAtomic,
} from "../util/fs-atomic.js";

export interface RunTddGreenOptions {
  repoDir: string;
  specPath: string;
  redManifestPath: string;
  outTelemetryPath: string;
  testCommand?: string;
  verifyRedFirst?: boolean;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  agent?: string;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
  maxContextTokens?: number;
}

export interface RunTddGreenResult {
  modifiedFiles: string[];
  telemetry: TelemetrySummaryV1;
  greenExitCode?: number;
}

export async function runTddGreen(
  options: RunTddGreenOptions,
): Promise<RunTddGreenResult> {
  const cfg = loadCliEnvConfig(options.env);

  // Fail closed: require valid RedManifestSchema AND existing safe RED test files first
  const rawManifest = readJsonFile(options.redManifestPath, "--red-manifest");
  const parsedManifest = RedManifestSchema.safeParse(rawManifest);
  if (!parsedManifest.success) {
    const issues = parsedManifest.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new CliError(
      "INVALID_RED_MANIFEST",
      `Refusing to run tdd-green without valid RedManifestSchema: ${issues}`,
      1,
    );
  }
  const redManifest = parsedManifest.data;

  const canonicalRepoRoot = fs.realpathSync(path.resolve(options.repoDir));
  const validatedTestFiles: string[] = [];
  const testSnippets: string[] = [];
  for (const testFile of redManifest.testFiles) {
    const safeRel = assertSafeSafeTestRelPath(testFile, "INVALID_RED_MANIFEST");
    if (!TEST_FILE_PATH_RE.test(safeRel)) {
      throw new CliError(
        "INVALID_RED_MANIFEST",
        `RED manifest entry "${testFile}" is not a valid test file path`,
        1,
      );
    }

    let absPath: string;
    try {
      absPath = assertPathWithinRoot(options.repoDir, safeRel);
    } catch (err) {
      if (err instanceof PathGuardError) {
        throw new CliError(err.code, err.message, 1);
      }
      throw err;
    }

    const relFromRoot = normalizeRelPosix(
      path.relative(canonicalRepoRoot, absPath),
    );
    assertSafeSafeTestRelPath(relFromRoot, "INVALID_RED_MANIFEST");
    if (!TEST_FILE_PATH_RE.test(relFromRoot)) {
      throw new CliError(
        "INVALID_RED_MANIFEST",
        `RED manifest entry "${relFromRoot}" is not a valid test file path`,
        1,
      );
    }

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(absPath);
    } catch {
      throw new CliError(
        "RED_TEST_MISSING",
        `RED manifest references missing test file "${relFromRoot}"`,
        1,
      );
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new CliError(
        "RED_TEST_MISSING",
        `RED manifest test file "${relFromRoot}" must be a regular non-symlink file`,
        1,
      );
    }
    validatedTestFiles.push(relFromRoot);
    const snippet = fs.readFileSync(absPath, "utf8").slice(0, 16_384);
    testSnippets.push(`### ${relFromRoot}\n${redactSecrets(snippet).redacted}`);
  }

  const testCommand = options.testCommand?.trim();
  if (options.verifyRedFirst && testCommand && testCommand.length > 0) {
    const preStatus = runTestCommand(
      options.repoDir,
      testCommand,
      validatedTestFiles,
      "RED_TEST_EXEC_ERROR",
    );
    if (preStatus === 0) {
      throw new CliError(
        "RED_TEST_PASSED",
        "Refusing to run tdd-green: RED tests already pass (exit 0) prior to implementation",
        1,
      );
    }
  }

  assertNotSymlink(options.specPath);
  let specText: string;
  try {
    specText = fs.readFileSync(options.specPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "read failed";
    throw new CliError("FILE_READ_ERROR", `Failed to read --spec: ${msg}`, 1);
  }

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
      { id: "spec", content: redactSecrets(specText).redacted, priority: "high" },
      ...(referencedFiles.length > 0
        ? [{ id: "target-files", content: referencedFiles, priority: "high" as const }]
        : []),
      { id: "red-tests", content: testSnippets.join("\n\n"), priority: "medium" },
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
          content: `${evaluated.segments.slice(1).map((s) => s.content).join("\n\n")}\n\nImplement minimal code to pass all RED tests without skipping tests, altering protected configs, or deleting unrelated code from existing files. Return ONLY raw valid JSON (no prose or markdown outside the JSON object) with shape: { "files": [{ "path": "...", "content": "..." }] }.`,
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
      `tdd-green edit batch failed validation: ${issues}`,
      1,
    );
  }

  const modifiedFiles = validateAndApplyRepoEdits({
    repoDir: options.repoDir,
    edits: parsedBatch.data.files,
    requireTestPathsOnly: false,
  });

  let greenExitCode: number | undefined;
  if (testCommand && testCommand.length > 0) {
    greenExitCode = runTestCommand(
      options.repoDir,
      testCommand,
      validatedTestFiles,
      "GREEN_TEST_EXEC_ERROR",
    );
    if (greenExitCode !== 0) {
      throw new CliError(
        "GREEN_TESTS_FAILED",
        `GREEN phase verification failed with exit code ${greenExitCode}`,
        1,
      );
    }
  }

  const telemetry = TelemetrySummarySchema.parse({
    runId: cfg.runId,
    totalCostUsd: response.costUsd,
    totalTokens: response.usage.inputTokens + response.usage.outputTokens,
    routedSkills: [],
    modelsUsed: [response.model],
    budgetExceeded: false,
  });

  writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);

  return {
    modifiedFiles,
    telemetry,
    ...(greenExitCode !== undefined ? { greenExitCode } : {}),
  };
}
