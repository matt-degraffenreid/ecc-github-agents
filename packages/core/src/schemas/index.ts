import yaml from "js-yaml";
import { z } from "zod";
import { containsSecret } from "../security/secret-redactor.js";
import { containsUnsafeUnicode } from "../security/unicode-safety.js";

export class CoreValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CoreValidationError";
    this.code = code;
  }
}

export const ModelTierSchema = z.enum(["fast", "standard", "reasoning"]);
export type ModelTier = z.infer<typeof ModelTierSchema>;

const MODEL_TIER_ALIASES: Readonly<Record<string, ModelTier>> = Object.freeze({
  fast: "fast",
  haiku: "fast",
  standard: "standard",
  sonnet: "standard",
  reasoning: "reasoning",
  opus: "reasoning",
});

export function normalizeModelTier(raw: string): ModelTier {
  const normalized = raw.trim().toLowerCase();
  const mapped = MODEL_TIER_ALIASES[normalized];
  if (!mapped) {
    throw new CoreValidationError(
      "INVALID_TIER",
      `Unsupported model tier "${raw}". Expected fast|standard|reasoning (or haiku|sonnet|opus).`,
    );
  }
  return mapped;
}

export const BlastRadiusTierSchema = z.enum([
  "trivial",
  "small",
  "standard",
  "large",
]);
export type BlastRadiusTier = z.infer<typeof BlastRadiusTierSchema>;

export const PipelineStageSchema = z.enum([
  "TRIAGE",
  "NEEDS_INFO",
  "PLAN_READY",
  "APPROVED_FOR_IMPLEMENTATION",
  "PR_OPEN",
  "SELF_HEALING",
  "ESCALATED",
]);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const PipelineStateSchema = z.object({
  schemaVersion: z.literal("ecc.pipeline.state.v1"),
  stage: PipelineStageSchema,
  issueNumber: z.number().int().min(1),
  prNumber: z.number().int().min(1).optional(),
  branch: z
    .string()
    .regex(/^agent\/issue-\d+$/)
    .optional(),
  blastRadiusTier: BlastRadiusTierSchema.optional(),
  planSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  approvedBy: z.string().min(1).optional(),
  healAttempts: z.number().int().min(0),
  lastErrorHash: z.string().min(1).optional(),
  cumulativeCostUsd: z.number().finite().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type PipelineStateV1 = z.infer<typeof PipelineStateSchema>;

export const MemoryKindSchema = z.enum([
  "context",
  "decision",
  "fact",
  "handoff",
  "lesson",
  "note",
  "preference",
  "runbook",
]);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const MemoryEntrySchema = z.object({
  schemaVersion: z.literal("ecc.memory.v1"),
  id: z.string().regex(/^mem_[a-z0-9][a-z0-9_-]{2,127}$/),
  scope: z.literal("team"),
  trust: z.literal("unreviewed"),
  kind: MemoryKindSchema,
  title: z
    .string()
    .min(1)
    .max(160)
    .refine((v) => !containsUnsafeUnicode(v), {
      message: "title must not contain unsafe BiDi or control characters",
    })
    .refine((v) => !containsSecret(v), {
      message: "title must not contain unredacted secrets",
    }),
  body: z
    .string()
    .min(1)
    .max(16000)
    .refine((v) => !containsUnsafeUnicode(v), {
      message: "body must not contain unsafe BiDi or control characters",
    })
    .refine((v) => !containsSecret(v), {
      message: "body must not contain unredacted secrets",
    }),
  sourceCommitSha: z.string().regex(/^[0-9a-f]{40}$/),
});
export const MemoryRecordSchema = MemoryEntrySchema;
export type MemoryEntryV1 = z.infer<typeof MemoryEntrySchema>;
export type MemoryRecordV1 = MemoryEntryV1;

export type MemoryDocumentParseResult =
  | { ok: true; data: MemoryEntryV1 }
  | { ok: false; error: string };

const MEMORY_FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseMemoryDocument(markdown: string): MemoryDocumentParseResult {
  if (containsUnsafeUnicode(markdown)) {
    return {
      ok: false,
      error: "Memory document contains unsafe BiDi or control characters",
    };
  }
  if (containsSecret(markdown)) {
    return {
      ok: false,
      error: "Memory document must not contain unredacted secrets",
    };
  }
  const match = MEMORY_FRONTMATTER_RE.exec(markdown);
  if (!match) {
    return {
      ok: false,
      error: "Memory document missing YAML frontmatter delimiters",
    };
  }

  let frontmatter: unknown;
  try {
    frontmatter = yaml.load(match[1] ?? "", { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      error: `Invalid memory frontmatter YAML: ${err instanceof Error ? err.message : "parse error"}`,
    };
  }

  if (
    typeof frontmatter !== "object" ||
    frontmatter === null ||
    Array.isArray(frontmatter)
  ) {
    return {
      ok: false,
      error: "Memory frontmatter must be a YAML mapping",
    };
  }

  const candidate = {
    ...(frontmatter as Record<string, unknown>),
    body: (match[2] ?? "").trim(),
  };

  const parsed = MemoryEntrySchema.safeParse(candidate);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    return { ok: false, error: details };
  }

  return { ok: true, data: parsed.data };
}

export function formatMemoryDocument(entry: MemoryEntryV1): string {
  const validated = MemoryEntrySchema.parse(entry);
  const frontmatterObj = {
    schemaVersion: validated.schemaVersion,
    id: validated.id,
    scope: validated.scope,
    trust: validated.trust,
    kind: validated.kind,
    title: validated.title,
    sourceCommitSha: validated.sourceCommitSha,
  };
  const header = yaml
    .dump(frontmatterObj, {
      schema: yaml.JSON_SCHEMA,
      lineWidth: -1,
      noRefs: true,
    })
    .trimEnd();
  const formatted = `---\n${header}\n---\n\n${validated.body.trim()}\n`;
  if (containsSecret(formatted)) {
    throw new CoreValidationError(
      "SECRET_IN_MEMORY_DOCUMENT",
      "Memory document must not contain unredacted secrets",
    );
  }
  return formatted;
}

export const ProviderNameSchema = z.enum([
  "anthropic",
  "openai-compatible",
  "vertex-anthropic",
  "bedrock-anthropic",
  "mock",
]);
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const StateStoreLedgerRowSchema = z.object({
  schemaVersion: z.literal("ecc.state-store.v1"),
  recordType: z.literal("llm_completion"),
  timestamp: z.iso.datetime(),
  requestId: z.string().min(1),
  runId: z.string().min(1),
  repository: z.string().min(1),
  agent: z.string().min(1),
  tier: ModelTierSchema,
  provider: ProviderNameSchema,
  model: z.string().min(1),
  inputTokens: z.number().int().min(0),
  cachedInputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  costUsd: z.number().finite().nonnegative(),
  redactionCount: z.number().int().min(0),
  status: z.enum(["ok", "budget_exceeded", "upstream_error"]),
});
export const StateStoreSchema = StateStoreLedgerRowSchema;
export type StateStoreLedgerRowV1 = z.infer<typeof StateStoreLedgerRowSchema>;

export const FindingSeveritySchema = z.enum([
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const FindingSchema = z
  .object({
    id: z.string().min(1),
    severity: FindingSeveritySchema,
    file: z.string().min(1),
    line: z.number().int().min(1).optional(),
    title: z.string().min(1),
    evidence: z.string().min(1),
    proof: z.string().optional(),
    fix: z.string().optional(),
    dimensions: z.array(z.string().min(1)),
  })
  .superRefine((finding, ctx) => {
    if (
      (finding.severity === "CRITICAL" || finding.severity === "HIGH") &&
      (typeof finding.proof !== "string" || finding.proof.trim().length === 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["proof"],
        message: "invalid_proof: CRITICAL and HIGH findings require a non-empty proof",
      });
    }
  });
export type FindingV1 = z.infer<typeof FindingSchema>;

export const FINDINGS_SCHEMA = z.array(FindingSchema);
export const FindingsSchema = FINDINGS_SCHEMA;

export const DimensionFindingsArtifactSchema = z.object({
  dimension: z.string().min(1),
  agent: z.string().min(1),
  ok: z.boolean(),
  error: z.string().optional(),
  findings: FINDINGS_SCHEMA,
  costUsd: z.number().finite().nonnegative(),
});
export type DimensionFindingsArtifactV1 = z.infer<
  typeof DimensionFindingsArtifactSchema
>;

export const VerdictStatsSchema = z.object({
  dimensions: z.number().int().min(0),
  failed: z.number().int().min(0),
  raw: z.number().int().min(0),
  unique: z.number().int().min(0),
  confirmed: z.number().int().min(0),
  unverified: z.number().int().min(0),
  uncertain: z.number().int().min(0),
  refuted: z.number().int().min(0),
});
export type VerdictStats = z.infer<typeof VerdictStatsSchema>;

export const VerdictSchema = z.object({
  verdict: z.enum(["CHANGES_REQUESTED", "CLEAN"]),
  incomplete: z.boolean(),
  blocking: FINDINGS_SCHEMA,
  advisory: FINDINGS_SCHEMA,
  stats: VerdictStatsSchema,
  totalCostUsd: z.number().finite().nonnegative(),
  error: z.string().optional(),
});
export const VERDICT_SCHEMA = VerdictSchema;
export type VerdictV1 = z.infer<typeof VerdictSchema>;

export const GatewayMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
});
export type GatewayMessage = z.infer<typeof GatewayMessageSchema>;

export const GatewayRequestSchema = z.object({
  runId: z.string().min(1),
  agent: z.string().min(1),
  tier: ModelTierSchema,
  maxBudgetUsd: z.number().finite().positive(),
  maxTokens: z.number().int().min(1).max(32768).optional(),
  systemPrefix: z.string().optional(),
  messages: z.array(GatewayMessageSchema).min(1),
  metadata: z
    .object({
      dimension: z.string().min(1).optional(),
      issueNumber: z.number().int().min(1).optional(),
      prNumber: z.number().int().min(1).optional(),
    })
    .optional(),
});
export type GatewayRequestV1 = z.infer<typeof GatewayRequestSchema>;

export const TelemetryReceiptSchema = z.object({
  requestId: z.string().min(1),
  runId: z.string().min(1),
  repository: z.string().min(1),
  tier: ModelTierSchema,
  costUsd: z.number().finite().nonnegative(),
  timestamp: z.iso.datetime(),
  digestSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type TelemetryReceiptV1 = z.infer<typeof TelemetryReceiptSchema>;

export const GatewayUsageSchema = z.object({
  inputTokens: z.number().int().min(0),
  cachedInputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
});
export type GatewayUsage = z.infer<typeof GatewayUsageSchema>;

export const GatewayResponseSchema = z.object({
  requestId: z.string().min(1),
  provider: ProviderNameSchema,
  model: z.string().min(1),
  content: z.string(),
  usage: GatewayUsageSchema,
  costUsd: z.number().finite().nonnegative(),
  redactionCount: z.number().int().min(0),
  receipt: TelemetryReceiptSchema,
});
export type GatewayResponseV1 = z.infer<typeof GatewayResponseSchema>;

export const RedManifestSchema = z.object({
  testFiles: z.array(z.string().min(1)).min(1),
  planTasks: z.array(
    z.object({
      task: z.string().min(1),
      testFile: z.string().min(1),
    }),
  ),
});
export type RedManifestV1 = z.infer<typeof RedManifestSchema>;

export const PlanOutputSchema = z.object({
  markdown: z.string().min(1),
  planSha256: z.string().regex(/^[0-9a-f]{64}$/),
  blastRadiusTier: BlastRadiusTierSchema,
  classification: z.string().min(1),
  completenessScore: z.number().finite().min(0).max(10),
  recommendedAgents: z.array(z.string().min(1)),
});
export type PlanOutputV1 = z.infer<typeof PlanOutputSchema>;

export const TelemetrySummarySchema = z.object({
  runId: z.string().min(1),
  totalCostUsd: z.number().finite().nonnegative(),
  totalTokens: z.number().int().min(0),
  routedSkills: z.array(z.string()),
  modelsUsed: z.array(z.string()),
  budgetExceeded: z.boolean(),
  errorHash: z.string().min(1).optional(),
});
export type TelemetrySummaryV1 = z.infer<typeof TelemetrySummarySchema>;

export const IssueInputSchema = z.object({
  number: z.number().int().min(1),
  title: z.string().min(1),
  body: z.string(),
  labels: z.array(z.string()).optional(),
  author: z.string().optional(),
  repository: z.string().optional(),
});
export type IssueInputV1 = z.infer<typeof IssueInputSchema>;

export const ReviewDimensionSpecSchema = z.union([
  z.string().min(1),
  z.object({
    key: z.string().min(1),
    label: z.string().optional(),
    agent: z.string().optional(),
  }),
]);
export type ReviewDimensionSpec = z.infer<typeof ReviewDimensionSpecSchema>;

export const ReviewContextSchema = z.object({
  prNumber: z.number().int().min(1).optional(),
  baseSha: z.string().min(1).optional(),
  headSha: z.string().min(1).optional(),
  repository: z.string().min(1).optional(),
  changedFiles: z.array(z.string()),
  diff: z.string(),
  hunkIndex: z
    .record(z.string(), z.array(z.number().int().min(1)))
    .optional(),
  expectedDimensions: z.array(ReviewDimensionSpecSchema),
});
export type ReviewContextV1 = z.infer<typeof ReviewContextSchema>;

export const CoreLogLevelSchema = z.enum(["debug", "info", "warn", "error"]);
export type CoreLogLevel = z.infer<typeof CoreLogLevelSchema>;

export interface CoreConfig {
  logLevel: CoreLogLevel;
  appSlug: string;
  maxDiffBytes: number;
  refuteMinConfidence: number;
  warnings: string[];
}

const APP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;

export function loadCoreConfig(
  env: Record<string, string | undefined> = process.env,
): CoreConfig {
  const warnings: string[] = [];

  // ECC_LOG_LEVEL: unset -> info; empty or invalid -> info + warning
  let logLevel: CoreLogLevel = "info";
  if (env.ECC_LOG_LEVEL !== undefined) {
    const parsedLevel = CoreLogLevelSchema.safeParse(env.ECC_LOG_LEVEL.trim());
    if (parsedLevel.success) {
      logLevel = parsedLevel.data;
    } else {
      warnings.push(
        `Invalid ECC_LOG_LEVEL "${env.ECC_LOG_LEVEL}"; defaulting to "info"`,
      );
    }
  }

  // ECC_APP_SLUG: unset -> ecc-automation; empty or invalid -> INVALID_APP_SLUG
  let appSlug = "ecc-automation";
  if (env.ECC_APP_SLUG !== undefined) {
    const candidate = env.ECC_APP_SLUG;
    if (candidate.length === 0 || !APP_SLUG_RE.test(candidate)) {
      throw new CoreValidationError(
        "INVALID_APP_SLUG",
        `Invalid ECC_APP_SLUG "${candidate}". Must match ${APP_SLUG_RE.source}.`,
      );
    }
    appSlug = candidate;
  }

  // ECC_MAX_DIFF_BYTES: unset -> 120000; integer 1000..500000; empty -> INVALID_INT
  let maxDiffBytes = 120000;
  if (env.ECC_MAX_DIFF_BYTES !== undefined) {
    const raw = env.ECC_MAX_DIFF_BYTES.trim();
    if (!/^\d+$/.test(raw)) {
      throw new CoreValidationError(
        "INVALID_INT",
        `Invalid ECC_MAX_DIFF_BYTES "${env.ECC_MAX_DIFF_BYTES}". Must be an integer between 1000 and 500000.`,
      );
    }
    const num = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(num) || num < 1000 || num > 500000) {
      throw new CoreValidationError(
        "INVALID_INT",
        `ECC_MAX_DIFF_BYTES ${num} out of range 1000..500000.`,
      );
    }
    maxDiffBytes = num;
  }

  // ECC_REFUTE_MIN_CONFIDENCE: unset -> 0.8; finite float 0.5..1.0; empty -> INVALID_CONFIDENCE
  let refuteMinConfidence = 0.8;
  if (env.ECC_REFUTE_MIN_CONFIDENCE !== undefined) {
    const raw = env.ECC_REFUTE_MIN_CONFIDENCE.trim();
    if (raw.length === 0) {
      throw new CoreValidationError(
        "INVALID_CONFIDENCE",
        "ECC_REFUTE_MIN_CONFIDENCE cannot be empty",
      );
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0.5 || num > 1.0) {
      throw new CoreValidationError(
        "INVALID_CONFIDENCE",
        `ECC_REFUTE_MIN_CONFIDENCE "${env.ECC_REFUTE_MIN_CONFIDENCE}" must be a finite number in [0.5, 1.0].`,
      );
    }
    refuteMinConfidence = num;
  }

  return {
    logLevel,
    appSlug,
    maxDiffBytes,
    refuteMinConfidence,
    warnings,
  };
}
