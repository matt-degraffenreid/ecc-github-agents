import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  BlastRadiusTierSchema,
  detectProjectStacks,
  IssueInputSchema,
  type ModelTier,
  PlanOutputSchema,
  type PlanOutputV1,
  redactSecrets,
  TelemetrySummarySchema,
  type TelemetrySummaryV1,
  wrapCanonicalSpec,
} from "@ecc-github-agents/core";
import { z } from "zod";
import { EccAssetLoader } from "../assets/ecc-asset-loader.js";
import {
  BudgetExceededError,
  type FetchLike,
  GatewayClient,
} from "../client/gateway-client.js";
import {
  assertReadOnlyToolsOnly,
  loadCliEnvConfig,
  resolveRequiredGatewayUrl,
} from "../config/env.js";
import {
  ContextGate,
  ContextGateExceededError,
  type ContextSegment,
} from "../context/context-gate.js";
import { CliError } from "../errors.js";
import {
  extractModelJson,
  readJsonFile,
  writeJsonAtomic,
} from "../util/fs-atomic.js";

const MAX_SCAN_FILES = 200;
const MAX_SCAN_FILE_BYTES = 64 * 1024;
const SKIP_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".ecc-ledger",
  ".tmp",
  "tmp",
]);
const MANIFEST_BASENAMES = new Set([
  "package.json",
  "tsconfig.json",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "cargo.toml",
  "pom.xml",
  "composer.json",
  "gemfile",
  "pubspec.yaml",
]);

const RawPlanResponseSchema = z.object({
  markdown: z.string().min(1),
  blastRadiusTier: BlastRadiusTierSchema.optional(),
  classification: z.string().min(1).optional(),
  completenessScore: z.number().finite().min(0).max(10).optional(),
  recommendedAgents: z.array(z.string().min(1)).optional(),
});

export interface RunPlanOptions {
  repoDir: string;
  issueJsonPath: string;
  outPlanPath: string;
  outTelemetryPath: string;
  env?: Record<string, string | undefined>;
  tier?: ModelTier;
  agent?: string;
  gatewayClient?: GatewayClient;
  fetchImpl?: FetchLike;
  maxContextTokens?: number;
}

export interface RunPlanResult {
  plan: PlanOutputV1;
  telemetry: TelemetrySummaryV1;
  detectedStacks: string[];
  routedSkills: string[];
}

function scanRepoReadOnly(repoDir: string): {
  files: string[];
  manifests: Record<string, string>;
} {
  const root = path.resolve(repoDir);
  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(root);
  } catch {
    throw new CliError(
      "INVALID_REPO",
      `Repository directory does not exist: "${repoDir}"`,
      1,
    );
  }
  if (!rootStat.isDirectory()) {
    throw new CliError(
      "INVALID_REPO",
      `Repository path is not a directory: "${repoDir}"`,
      1,
    );
  }

  const files: string[] = [];
  const manifests: Record<string, string> = {};

  const walk = (relPrefix: string): void => {
    if (files.length >= MAX_SCAN_FILES) {
      return;
    }
    const dirAbs =
      relPrefix.length === 0 ? root : assertPathWithinRoot(root, relPrefix);
    const entries = fs.readdirSync(dirAbs).sort();
    for (const name of entries) {
      if (files.length >= MAX_SCAN_FILES) {
        break;
      }
      const relPosix = relPrefix.length === 0 ? name : `${relPrefix}/${name}`;
      let absPath: string;
      try {
        absPath = assertPathWithinRoot(root, relPosix);
      } catch {
        continue;
      }
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(absPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        if (!SKIP_SCAN_DIRS.has(name)) {
          walk(relPosix);
        }
        continue;
      }
      if (!stat.isFile()) {
        continue;
      }
      files.push(relPosix);
      if (
        MANIFEST_BASENAMES.has(name.toLowerCase()) &&
        stat.size <= MAX_SCAN_FILE_BYTES
      ) {
        manifests[relPosix] = fs.readFileSync(absPath, "utf8");
      }
    }
  };

  walk("");
  return { files, manifests };
}

function parsePlanContent(rawContent: string): {
  markdown: string;
  blastRadiusTier: "trivial" | "small" | "standard" | "large";
  classification: string;
  completenessScore: number;
  recommendedAgents: string[];
} {
  try {
    const json = extractModelJson(rawContent);
    const parsed = RawPlanResponseSchema.safeParse(json);
    if (parsed.success) {
      return {
        markdown: parsed.data.markdown,
        blastRadiusTier: parsed.data.blastRadiusTier ?? "standard",
        classification: parsed.data.classification ?? "feature",
        completenessScore: parsed.data.completenessScore ?? 8,
        recommendedAgents:
          parsed.data.recommendedAgents && parsed.data.recommendedAgents.length > 0
            ? parsed.data.recommendedAgents
            : ["tdd-guide", "code-reviewer"],
      };
    }
  } catch {
    // Allow raw Markdown fallback when model responds directly with an RFC
  }

  const trimmed = rawContent.trim();
  if (trimmed.length === 0) {
    throw new CliError("INVALID_MODEL_OUTPUT", "Planner returned empty response", 1);
  }

  return {
    markdown: trimmed,
    blastRadiusTier: "standard",
    classification: "feature",
    completenessScore: 8,
    recommendedAgents: ["tdd-guide", "code-reviewer"],
  };
}

export async function runPlan(options: RunPlanOptions): Promise<RunPlanResult> {
  const cfg = loadCliEnvConfig(options.env);
  assertReadOnlyToolsOnly(cfg.allowedTools, "plan");

  const rawIssue = readJsonFile(options.issueJsonPath, "--issue-json");
  const parsedIssue = IssueInputSchema.safeParse(rawIssue);
  if (!parsedIssue.success) {
    const issues = parsedIssue.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new CliError(
      "INVALID_ISSUE_INPUT",
      `Invalid issue input JSON: ${issues}`,
      1,
    );
  }
  const issue = parsedIssue.data;

  const { files, manifests } = scanRepoReadOnly(options.repoDir);
  const detected = detectProjectStacks(files, manifests);
  const detectedStacks = detected.map((d) => d.stack);
  const overlays = [...new Set(detected.flatMap((d) => d.overlays))];

  const assetLoader = new EccAssetLoader({
    ...(cfg.assetsDir !== undefined ? { assetsDir: cfg.assetsDir } : {}),
  });
  const agentName = options.agent ?? cfg.agent ?? "planner";
  const tier = options.tier ?? cfg.modelTier ?? "reasoning";
  const agentPrompt = assetLoader.loadAgentPrompt(agentName);
  const rules = assetLoader.loadRulesForStacks(overlays);

  const routingQuery = [
    issue.title,
    issue.body,
    ...(issue.labels ?? []),
    ...detectedStacks,
  ].join(" ");
  const skillRouting = assetLoader.routeSkillsForContext(
    routingQuery,
    cfg.contextGateMode,
  );
  const routedSkillIds = skillRouting.routedSkills.map((s) => s.entry.id);

  const profile = assetLoader.loadLeanProfile();
  const contextGate = new ContextGate({
    mode: cfg.contextGateMode,
    maxTokens: options.maxContextTokens ?? Math.max(profile.maxTokens, 32_000),
  });

  const segments: ContextSegment[] = [
    {
      id: "agent-prompt",
      content: agentPrompt.content,
      priority: "high",
    },
    {
      id: "issue",
      content: redactSecrets(
        `Issue #${issue.number}: ${issue.title}\n\n${issue.body}`,
      ).redacted,
      priority: "high",
    },
    {
      id: "repo-tree",
      content: `Stacks: ${detectedStacks.join(", ") || "unknown"}\nFiles (${files.length}):\n${files.join("\n")}`,
      priority: "medium",
    },
    ...(skillRouting.contextText.length > 0
      ? [
          {
            id: "routed-skills",
            content: skillRouting.contextText,
            priority: "low" as const,
          },
        ]
      : []),
    ...(rules.length > 0
      ? [
          {
            id: "rules",
            content: rules.map((r) => `### ${r.file}\n${r.content}`).join("\n\n"),
            priority: "low" as const,
          },
        ]
      : []),
  ];

  let evaluated: ReturnType<ContextGate["evaluate"]>;
  try {
    evaluated = contextGate.evaluate(segments);
  } catch (err) {
    if (err instanceof ContextGateExceededError) {
      const checkpoint = TelemetrySummarySchema.parse({
        runId: cfg.runId,
        totalCostUsd: 0,
        totalTokens: err.rawTokens,
        routedSkills: routedSkillIds,
        modelsUsed: [],
        budgetExceeded: false,
      });
      writeJsonAtomic(options.outTelemetryPath, checkpoint, 0o600);
    }
    throw err;
  }

  const systemPrefix = evaluated.segments
    .filter((s) => s.id !== "issue" && s.id !== "repo-tree")
    .map((s) => s.content)
    .join("\n\n");
  const userContent = evaluated.segments
    .filter((s) => s.id === "issue" || s.id === "repo-tree")
    .map((s) => s.content)
    .join("\n\n");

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
      maxTokens: 8_192,
      systemPrefix:
        systemPrefix.length > 0 ? systemPrefix : agentPrompt.content,
      messages: [
        {
          role: "user",
          content: `${userContent}\n\nReturn ONLY valid JSON with shape: { "markdown": "# Implementation Plan\\n...", "blastRadiusTier": "trivial"|"small"|"standard"|"large", "classification": "bug"|"feature"|"chore"|"security", "completenessScore": 0..10, "recommendedAgents": ["tdd-guide", "code-reviewer"] }.`,
        },
      ],
      metadata: {
        issueNumber: issue.number,
      },
    });
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      const partialTelemetry = TelemetrySummarySchema.parse({
        runId: cfg.runId,
        totalCostUsd: err.partialCostUsd,
        totalTokens: 0,
        routedSkills: routedSkillIds,
        modelsUsed: [],
        budgetExceeded: true,
      });
      writeJsonAtomic(options.outTelemetryPath, partialTelemetry, 0o600);
    }
    throw err;
  }

  const parsedPlan = parsePlanContent(response.content);
  const canonical = wrapCanonicalSpec(parsedPlan.markdown);

  const plan = PlanOutputSchema.parse({
    markdown: canonical.wrapped,
    planSha256: canonical.planSha256,
    blastRadiusTier: parsedPlan.blastRadiusTier,
    classification: parsedPlan.classification,
    completenessScore: parsedPlan.completenessScore,
    recommendedAgents: parsedPlan.recommendedAgents,
  });

  const telemetry = TelemetrySummarySchema.parse({
    runId: cfg.runId,
    totalCostUsd: response.costUsd,
    totalTokens: response.usage.inputTokens + response.usage.outputTokens,
    routedSkills: routedSkillIds,
    modelsUsed: [response.model],
    budgetExceeded: false,
  });

  writeJsonAtomic(options.outPlanPath, plan, 0o600);
  writeJsonAtomic(options.outTelemetryPath, telemetry, 0o600);

  return {
    plan,
    telemetry,
    detectedStacks,
    routedSkills: routedSkillIds,
  };
}
