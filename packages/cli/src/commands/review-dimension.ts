import {
  detectProjectStacks,
  DimensionFindingsArtifactSchema,
  type DimensionFindingsArtifactV1,
  FINDINGS_SCHEMA,
  type ModelTier,
  redactSecrets,
  ReviewContextSchema,
} from "@ecc-github-agents/core";
import { EccAssetLoader } from "../assets/ecc-asset-loader.js";
import { type FetchLike, GatewayClient } from "../client/gateway-client.js";
import {
  assertNoToolsAllowed,
  loadCliEnvConfig,
  resolveRequiredGatewayUrl,
} from "../config/env.js";
import { CliError } from "../errors.js";
import {
  extractModelJson,
  readJsonFile,
  writeJsonAtomic,
} from "../util/fs-atomic.js";

export interface RunReviewDimensionOptions {
  contextPath: string;
  rulesDir: string;
  outPath: string;
  dimension?: string;
  agent?: string;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
}

function writeFailClosedArtifact(
  outPath: string,
  dimension: string,
  agent: string,
  errorMessage: string,
): DimensionFindingsArtifactV1 {
  const safeDimension = dimension.trim().length > 0 ? dimension.trim() : "unknown";
  const safeAgent = agent.trim().length > 0 ? agent.trim() : "code-reviewer";
  const artifact = DimensionFindingsArtifactSchema.parse({
    dimension: safeDimension,
    agent: safeAgent,
    ok: false,
    error: redactSecrets(errorMessage).redacted,
    findings: [],
    costUsd: 0,
  });
  writeJsonAtomic(outPath, artifact, 0o600);
  return artifact;
}

function extractRawFindingsList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (
    typeof payload === "object" &&
    payload !== null &&
    Array.isArray((payload as { findings?: unknown }).findings)
  ) {
    return (payload as { findings: unknown[] }).findings;
  }
  throw new CliError(
    "INVALID_FINDINGS_OUTPUT",
    "Model output must be a JSON array of findings or { findings: [...] }",
    1,
  );
}

export async function runReviewDimension(
  options: RunReviewDimensionOptions,
): Promise<DimensionFindingsArtifactV1> {
  const env = options.env ?? process.env;
  let resolvedDimension = options.dimension?.trim() || env.ECC_DIMENSION_KEY?.trim() || "";
  let resolvedAgent = options.agent?.trim() || env.ECC_AGENT?.trim() || "code-reviewer";

  try {
    const cfg = loadCliEnvConfig(env);
    resolvedDimension = options.dimension?.trim() || cfg.dimensionKey || "";
    resolvedAgent = options.agent?.trim() || cfg.agent || "code-reviewer";

    if (resolvedDimension.length === 0) {
      throw new CliError(
        "MISSING_DIMENSION",
        "Review dimension is required via --dimension or ECC_DIMENSION_KEY",
        1,
      );
    }

    // Fail-closed: zero tool execution permitted for reviewers (no Bash/Write/Edit)
    assertNoToolsAllowed(cfg.allowedTools, "review-dimension");

    const rawContext = readJsonFile(options.contextPath, "--context");
    const parsedContext = ReviewContextSchema.safeParse(rawContext);
    if (!parsedContext.success) {
      const issues = parsedContext.error.issues
        .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
        .join("; ");
      throw new CliError(
        "INVALID_REVIEW_CONTEXT",
        `Invalid review context JSON: ${issues}`,
        1,
      );
    }
    const context = parsedContext.data;

    const assetLoader = new EccAssetLoader({
      ...(cfg.assetsDir !== undefined ? { assetsDir: cfg.assetsDir } : {}),
    });
    const agentPrompt = assetLoader.loadAgentPrompt(resolvedAgent);
    const detected = detectProjectStacks(context.changedFiles);
    const stackOverlays = [...new Set(detected.flatMap((d) => d.overlays))];
    const rules = assetLoader.loadRulesForStacks(stackOverlays, options.rulesDir);

    const dimensionLabel = cfg.dimensionLabel ?? resolvedDimension;
    const tier = options.tier ?? cfg.modelTier ?? "standard";

    const systemPrefix = [
      agentPrompt.content,
      `Review Dimension: ${dimensionLabel} (${resolvedDimension}).`,
      "Security Constraint: You have ZERO tools (no Bash, Write, or Edit). Analyze the diff read-only.",
      'Output Contract: Return ONLY valid JSON with shape { "findings": [{ "id": "F1", "severity": "CRITICAL"|"HIGH"|"MEDIUM"|"LOW", "file": "path/to/file", "line": 1, "title": "Short summary", "evidence": "Concrete snippet or line reference from the diff", "proof": "Required non-empty exploit/failure proof for CRITICAL or HIGH findings", "fix": "Suggested fix" }] }. Return { "findings": [] } when there are no findings. Every finding MUST include non-empty strings for "id", "severity", "file", "title", and "evidence". Every CRITICAL or HIGH finding MUST include a non-empty "proof" string citing concrete evidence.',
      ...(rules.length > 0
        ? [
            "Rules:",
            ...rules.map((r) => `### ${r.file}\n${r.content}`),
          ]
        : []),
    ].join("\n\n");

    const client =
      options.gatewayClient ??
      new GatewayClient({
        baseUrl: resolveRequiredGatewayUrl(cfg),
        env,
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      });

    const response = await client.complete({
      runId: cfg.runId,
      agent: resolvedAgent,
      tier,
      maxBudgetUsd: cfg.maxBudgetUsd,
      systemPrefix,
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            dimension: resolvedDimension,
            prNumber: context.prNumber,
            changedFiles: context.changedFiles,
            hunkIndex: context.hunkIndex,
            diff: redactSecrets(context.diff).redacted,
          }),
        },
      ],
      metadata: {
        dimension: resolvedDimension,
        ...(context.prNumber !== undefined ? { prNumber: context.prNumber } : {}),
      },
    });

    const rawJson = extractModelJson(response.content);
    const rawList = extractRawFindingsList(rawJson);

    const normalizedList = rawList.map((item) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        return item;
      }
      const rec = item as Record<string, unknown>;
      const dims = Array.isArray(rec.dimensions)
        ? rec.dimensions.filter((d): d is string => typeof d === "string" && d.length > 0)
        : [];
      return {
        ...rec,
        dimensions: dims.length > 0 ? dims : [resolvedDimension],
      };
    });

    const parsedFindings = FINDINGS_SCHEMA.safeParse(normalizedList);
    if (!parsedFindings.success) {
      const issues = parsedFindings.error.issues
        .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
        .join("; ");
      throw new CliError(
        "INVALID_FINDINGS_SCHEMA",
        `Reviewer findings failed FINDINGS_SCHEMA validation: ${issues}`,
        1,
      );
    }

    const artifact = DimensionFindingsArtifactSchema.parse({
      dimension: resolvedDimension,
      agent: resolvedAgent,
      ok: true,
      findings: parsedFindings.data,
      costUsd: response.costUsd,
    });

    writeJsonAtomic(options.outPath, artifact, 0o600);
    return artifact;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unknown review-dimension error";
    writeFailClosedArtifact(
      options.outPath,
      resolvedDimension || "unknown",
      resolvedAgent || "code-reviewer",
      message,
    );
    throw err;
  }
}
