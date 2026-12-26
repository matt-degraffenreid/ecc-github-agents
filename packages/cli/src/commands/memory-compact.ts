import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  containsSecret,
  formatMemoryDocument,
  MemoryEntrySchema,
  type MemoryEntryV1,
  type ModelTier,
  parseMemoryDocument,
  PathGuardError,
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
  resolveRequiredGatewayUrl,
  validateCommitSha,
} from "../config/env.js";
import { CliError } from "../errors.js";
import {
  assertNoSymlinkInPath,
  extractModelJson,
  writeFileAtomic,
  writeJsonAtomic,
} from "../util/fs-atomic.js";

export interface RunMemoryCompactOptions {
  diffPath: string;
  memoryDir: string;
  enforceSchema?: string;
  commitSha?: string;
  outTelemetryPath?: string;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  agent?: string;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
}

export interface RunMemoryCompactResult {
  ok: boolean;
  writtenFiles: string[];
  entries: MemoryEntryV1[];
  skippedEmptyDiff: boolean;
  telemetry?: TelemetrySummaryV1;
}

function parseProposedMemoryEntries(
  payload: unknown,
  commitSha: string,
): MemoryEntryV1[] {
  const entries: MemoryEntryV1[] = [];

  if (
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    Array.isArray((payload as { documents?: unknown }).documents)
  ) {
    const docs = (payload as { documents: unknown[] }).documents;
    for (const doc of docs) {
      if (typeof doc !== "string") {
        throw new CliError(
          "INVALID_MEMORY_ENTRY",
          "Memory document entry must be a string",
          1,
        );
      }
      const parsed = parseMemoryDocument(doc);
      if (!parsed.ok) {
        throw new CliError(
          "INVALID_MEMORY_ENTRY",
          `Memory document failed ecc.memory.v1 validation: ${parsed.error}`,
          1,
        );
      }
      if (parsed.data.sourceCommitSha !== commitSha) {
        throw new CliError(
          "INVALID_COMMIT_SHA",
          `Memory entry "${parsed.data.id}" sourceCommitSha does not match ${commitSha}`,
          1,
        );
      }
      entries.push(parsed.data);
    }
    return entries;
  }

  const rawList = Array.isArray(payload)
    ? payload
    : typeof payload === "object" &&
        payload !== null &&
        Array.isArray((payload as { entries?: unknown }).entries)
      ? (payload as { entries: unknown[] }).entries
      : null;

  if (rawList === null) {
    throw new CliError(
      "INVALID_MEMORY_OUTPUT",
      "Memory observer output must be an array, { entries: [...] }, or { documents: [...] }",
      1,
    );
  }

  for (const item of rawList) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new CliError(
        "INVALID_MEMORY_ENTRY",
        "Each memory entry must be a JSON object",
        1,
      );
    }
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.sourceCommitSha === "string" &&
      rec.sourceCommitSha !== commitSha
    ) {
      throw new CliError(
        "INVALID_COMMIT_SHA",
        `Memory entry sourceCommitSha "${rec.sourceCommitSha}" does not match "${commitSha}"`,
        1,
      );
    }

    // Do NOT backfill missing/wrong `trust`: bot proposals MUST explicitly declare `trust: "unreviewed"`
    const candidate = {
      schemaVersion: rec.schemaVersion ?? "ecc.memory.v1",
      scope: rec.scope ?? "team",
      ...rec,
      sourceCommitSha: rec.sourceCommitSha ?? commitSha,
    };

    const parsed = MemoryEntrySchema.safeParse(candidate);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
        .join("; ");
      throw new CliError(
        "INVALID_MEMORY_ENTRY",
        `Memory entry failed ecc.memory.v1 validation: ${issues}`,
        1,
      );
    }
    entries.push(parsed.data);
  }

  return entries;
}

export async function runMemoryCompact(
  options: RunMemoryCompactOptions,
): Promise<RunMemoryCompactResult> {
  const env = options.env ?? process.env;
  const cfg = loadCliEnvConfig(env);

  const enforceSchema = options.enforceSchema ?? "ecc.memory.v1";
  if (enforceSchema !== "ecc.memory.v1") {
    throw new CliError(
      "INVALID_SCHEMA",
      `Unsupported --enforce-schema "${enforceSchema}". Expected "ecc.memory.v1".`,
      1,
    );
  }

  const commitSha = validateCommitSha(options.commitSha ?? cfg.commitSha);

  assertNoSymlinkInPath(options.diffPath);
  let rawDiff: string;
  try {
    rawDiff = fs.readFileSync(options.diffPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "read failed";
    throw new CliError("FILE_READ_ERROR", `Failed to read --diff: ${msg}`, 1);
  }

  if (rawDiff.trim().length === 0) {
    return {
      ok: true,
      writtenFiles: [],
      entries: [],
      skippedEmptyDiff: true,
    };
  }

  const memoryDirAbs = path.resolve(options.memoryDir);
  assertNoSymlinkInPath(memoryDirAbs);

  const assetLoader = new EccAssetLoader({
    ...(cfg.assetsDir !== undefined ? { assetsDir: cfg.assetsDir } : {}),
  });
  const agentName = options.agent ?? cfg.agent ?? "memory-observer";
  const tier = options.tier ?? cfg.modelTier ?? "fast";
  const agentPrompt = assetLoader.loadAgentPrompt(agentName);

  const client =
    options.gatewayClient ??
    new GatewayClient({
      baseUrl: resolveRequiredGatewayUrl(cfg),
      env,
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    });

  let response;
  try {
    response = await client.complete({
      runId: cfg.runId,
      agent: agentName,
      tier,
      maxBudgetUsd: cfg.maxBudgetUsd,
      systemPrefix: `${agentPrompt.content}\n\nExtract zero or more durable team lessons as JSON { "entries": [{ "schemaVersion": "ecc.memory.v1", "id": "mem_...", "scope": "team", "trust": "unreviewed", "kind": "lesson|decision|fact|context|handoff|note|preference|runbook", "title": "...", "body": "...", "sourceCommitSha": "${commitSha}" }] }. Never include secrets or BiDi characters.`,
      messages: [
        {
          role: "user",
          content: `Commit: ${commitSha}\n\nDiff:\n${redactSecrets(rawDiff).redacted.slice(0, 60_000)}`,
        },
      ],
    });
  } catch (err) {
    if (err instanceof BudgetExceededError && options.outTelemetryPath) {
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
  const validatedEntries = parseProposedMemoryEntries(rawJson, commitSha);

  const telemetry = TelemetrySummarySchema.parse({
    runId: cfg.runId,
    totalCostUsd: response.costUsd,
    totalTokens: response.usage.inputTokens + response.usage.outputTokens,
    routedSkills: [],
    modelsUsed: [response.model],
    budgetExceeded: false,
  });

  if (validatedEntries.length === 0) {
    if (options.outTelemetryPath) {
      writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);
    }
    return {
      ok: true,
      writtenFiles: [],
      entries: [],
      skippedEmptyDiff: false,
      telemetry,
    };
  }

  // Validate ALL destination paths and format ALL documents before touching disk
  const seenIds = new Set<string>();
  const plannedWrites: Array<{ absPath: string; relPath: string; content: string }> =
    [];

  assertNoSymlinkInPath(memoryDirAbs);
  fs.mkdirSync(memoryDirAbs, { recursive: true });
  assertNoSymlinkInPath(memoryDirAbs);

  for (const entry of validatedEntries) {
    if (seenIds.has(entry.id)) {
      throw new CliError(
        "DUPLICATE_MEMORY_ID",
        `Duplicate memory entry ID "${entry.id}" in compaction batch`,
        1,
      );
    }
    seenIds.add(entry.id);

    const fileName = `${entry.id}.md`;
    let absPath: string;
    try {
      absPath = assertPathWithinRoot(memoryDirAbs, fileName);
    } catch (err) {
      if (err instanceof PathGuardError) {
        throw new CliError(err.code, err.message, 1);
      }
      throw err;
    }

    const formatted = formatMemoryDocument(entry);
    if (containsSecret(formatted)) {
      throw new CliError(
        "INVALID_MEMORY_ENTRY",
        `Formatted memory document "${entry.id}" contains unredacted secrets`,
        1,
      );
    }

    plannedWrites.push({
      absPath,
      relPath: fileName,
      content: formatted,
    });
  }

  for (const item of plannedWrites) {
    writeFileAtomic(item.absPath, item.content, 0o600);
  }

  if (options.outTelemetryPath) {
    writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);
  }

  return {
    ok: true,
    writtenFiles: plannedWrites.map((w) => w.relPath),
    entries: validatedEntries,
    skippedEmptyDiff: false,
    telemetry,
  };
}
