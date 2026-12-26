import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  dedupAndSynthesizeVerdict,
  deduplicateFindings,
  DimensionFindingsArtifactSchema,
  type FindingV1,
  type ModelTier,
  PathGuardError,
  redactSecrets,
  ReviewContextSchema,
  type SkepticResult,
  VerdictSchema,
  type VerdictV1,
} from "@ecc-github-agents/core";
import { z } from "zod";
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

export interface RunVerifyFindingsOptions {
  barrierDir: string;
  outPath: string;
  refuteMinConfidence?: number;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  agent?: string;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
}

const SkepticItemSchema = z.object({
  findingId: z.string().min(1),
  status: z.enum(["confirmed", "unverified", "uncertain", "refuted"]),
  confidence: z.number().finite().min(0).max(1),
  reason: z.string().optional(),
});

const SkepticArraySchema = z.array(SkepticItemSchema);

function discoverDimensionArtifactPath(
  barrierDir: string,
  dimension: string,
): string | null {
  const candidates = [
    path.join(dimension, "findings.json"),
    path.join(`review-findings-${dimension}`, "findings.json"),
    `findings-${dimension}.json`,
    `${dimension}.json`,
  ];

  for (const relCandidate of candidates) {
    let absPath: string;
    try {
      absPath = assertPathWithinRoot(barrierDir, relCandidate);
    } catch {
      continue;
    }
    try {
      const stat = fs.lstatSync(absPath);
      if (!stat.isSymbolicLink() && stat.isFile()) {
        return absPath;
      }
    } catch {
      // Try next layout
    }
  }
  return null;
}

function parseSkepticResponse(rawContent: string): SkepticResult[] {
  const json = extractModelJson(rawContent);
  const candidate = Array.isArray(json)
    ? json
    : typeof json === "object" &&
        json !== null &&
        Array.isArray((json as { results?: unknown }).results)
      ? (json as { results: unknown[] }).results
      : null;

  if (candidate === null) {
    throw new CliError(
      "INVALID_SKEPTIC_OUTPUT",
      "Skeptic response must be a JSON array or { results: [...] }",
      1,
    );
  }

  const parsed = SkepticArraySchema.safeParse(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new CliError(
      "INVALID_SKEPTIC_OUTPUT",
      `Skeptic results failed validation: ${issues}`,
      1,
    );
  }

  return parsed.data.map((item) => ({
    findingId: item.findingId,
    status: item.status,
    confidence: item.confidence,
    ...(item.reason !== undefined ? { reason: item.reason } : {}),
  }));
}

export async function runVerifyFindings(
  options: RunVerifyFindingsOptions,
): Promise<VerdictV1> {
  const env = options.env ?? process.env;
  const cfg = loadCliEnvConfig(env);
  assertNoToolsAllowed(cfg.allowedTools, "verify-findings");

  const refuteMinConfidence =
    options.refuteMinConfidence ?? cfg.refuteMinConfidence;

  let contextPath: string;
  try {
    contextPath = assertPathWithinRoot(options.barrierDir, "context.json");
  } catch (err) {
    if (err instanceof PathGuardError) {
      throw new CliError(err.code, err.message, 1);
    }
    throw err;
  }

  const rawContext = readJsonFile(contextPath, "barrier context.json");
  const parsedContext = ReviewContextSchema.safeParse(rawContext);
  if (!parsedContext.success) {
    const issues = parsedContext.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new CliError(
      "INVALID_REVIEW_CONTEXT",
      `Invalid barrier context.json: ${issues}`,
      1,
    );
  }
  const context = parsedContext.data;

  const expectedDimensions = context.expectedDimensions.map((entry) =>
    typeof entry === "string" ? entry : entry.key,
  );

  const rawFindings: FindingV1[] = [];
  const missingDimensions: string[] = [];
  const failedDimensions: string[] = [];
  let totalCostUsd = 0;

  for (const dim of expectedDimensions) {
    const artifactPath = discoverDimensionArtifactPath(options.barrierDir, dim);
    if (artifactPath === null) {
      missingDimensions.push(dim);
      continue;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(fs.readFileSync(artifactPath, "utf8")) as unknown;
    } catch {
      failedDimensions.push(dim);
      continue;
    }

    const parsedArtifact = DimensionFindingsArtifactSchema.safeParse(rawJson);
    if (!parsedArtifact.success) {
      failedDimensions.push(dim);
      continue;
    }

    totalCostUsd += parsedArtifact.data.costUsd;
    if (!parsedArtifact.data.ok) {
      failedDimensions.push(dim);
      continue;
    }

    rawFindings.push(...parsedArtifact.data.findings);
  }

  const deduped = deduplicateFindings(rawFindings);
  const highOrCritical = deduped.filter(
    (f) => f.severity === "CRITICAL" || f.severity === "HIGH",
  );

  let skepticResults: SkepticResult[] = [];
  let skepticError: string | undefined;

  if (highOrCritical.length > 0) {
    const assetLoader = new EccAssetLoader({
      ...(cfg.assetsDir !== undefined ? { assetsDir: cfg.assetsDir } : {}),
    });
    const agentName = options.agent ?? cfg.agent ?? "review-skeptic";
    const tier = options.tier ?? cfg.modelTier ?? "reasoning";
    const agentPrompt = assetLoader.loadAgentPrompt(agentName);

    try {
      const client =
        options.gatewayClient ??
        new GatewayClient({
          baseUrl: resolveRequiredGatewayUrl(cfg),
          env,
          ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        });

      const response = await client.complete({
        runId: cfg.runId,
        agent: agentName,
        tier,
        maxBudgetUsd: cfg.maxBudgetUsd,
        systemPrefix: `${agentPrompt.content}\n\nVerify each CRITICAL/HIGH finding independently. Return JSON { "results": [{ "findingId", "status": "confirmed"|"unverified"|"uncertain"|"refuted", "confidence": 0..1, "reason" }] }.`,
        messages: [
          {
            role: "user",
            content: JSON.stringify({
              prNumber: context.prNumber,
              refuteMinConfidence,
              findings: highOrCritical,
              diff: redactSecrets(context.diff).redacted,
            }),
          },
        ],
        metadata: {
          ...(context.prNumber !== undefined ? { prNumber: context.prNumber } : {}),
        },
      });

      totalCostUsd += response.costUsd;
      skepticResults = parseSkepticResponse(response.content);
    } catch (err) {
      // Fail-closed skeptic rule: retain all CRITICAL/HIGH findings in blocking,
      // mark incomplete: true and verdict: CHANGES_REQUESTED, and emit verdict.json cleanly.
      const msg =
        err instanceof Error ? err.message : "Skeptic verification failed";
      skepticError = redactSecrets(msg).redacted;
      skepticResults = [];
    }
  }

  let verdict = dedupAndSynthesizeVerdict({
    findings: rawFindings,
    skepticResults,
    expectedDimensions,
    failedDimensions,
    missingDimensions,
    totalCostUsd,
    refuteMinConfidence,
    ...(skepticError !== undefined ? { error: skepticError } : {}),
  });

  if (skepticError !== undefined) {
    verdict = VerdictSchema.parse({
      ...verdict,
      verdict: "CHANGES_REQUESTED",
      incomplete: true,
      error: skepticError,
    });
  }

  writeJsonAtomic(options.outPath, verdict, 0o600);
  return verdict;
}
