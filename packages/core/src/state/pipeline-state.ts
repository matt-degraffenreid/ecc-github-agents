import crypto from "node:crypto";
import {
  type GatewayUsage,
  type ModelTier,
  PipelineStateSchema,
  type PipelineStateV1,
  type TelemetryReceiptV1,
} from "../schemas/index.js";

export const SPEC_START_MARKER = "<!-- ecc-spec-start -->";
export const SPEC_END_MARKER = "<!-- ecc-spec-end -->";

const EMBEDDED_STATE_COMMENT_RE = /<!--\s*ecc-pipeline-state:v1[\s\S]*?-->/g;
const EMBEDDED_SPEC_MARKER_RE = /<!--\s*ecc-spec-(?:start|end)\s*-->/g;
const STATE_BLOCK_RE = /<!--\s*ecc-pipeline-state:v1\s+([\s\S]*?)\s*-->/g;

export interface TierPricingUsdPerMillion {
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
}

export const MODEL_TIER_PRICING_USD_PER_MTOK: Readonly<
  Record<ModelTier, TierPricingUsdPerMillion>
> = Object.freeze({
  fast: Object.freeze({ input: 0.8, cachedInput: 0.08, output: 4.0 }),
  standard: Object.freeze({ input: 3.0, cachedInput: 0.3, output: 15.0 }),
  reasoning: Object.freeze({ input: 15.0, cachedInput: 1.5, output: 75.0 }),
});

export function calculateUsageCostUsd(
  tier: ModelTier,
  usage: Pick<GatewayUsage, "inputTokens" | "outputTokens"> & {
    cachedInputTokens?: number;
  },
  customPricing?: TierPricingUsdPerMillion,
): number {
  const pricing = customPricing ?? MODEL_TIER_PRICING_USD_PER_MTOK[tier];
  const inputTokens = Math.max(0, Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0);
  const rawCached =
    usage.cachedInputTokens !== undefined && Number.isFinite(usage.cachedInputTokens)
      ? Math.max(0, usage.cachedInputTokens)
      : 0;
  const cachedInputTokens = Math.min(inputTokens, rawCached);
  const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens);
  const outputTokens = Math.max(0, Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0);

  const rawUsd =
    (uncachedInputTokens * pricing.input +
      cachedInputTokens * pricing.cachedInput +
      outputTokens * pricing.output) /
    1_000_000;

  return Math.round(rawUsd * 1_000_000) / 1_000_000;
}

export function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export interface WrappedCanonicalSpec {
  wrapped: string;
  canonicalSpec: string;
  planSha256: string;
}

const MAX_MARKER_STRIP_PASSES = 20;

/**
 * Strips any model-spoofed pipeline state or spec boundary comments iteratively
 * to a fixed point before trimming, computing `planSha256`, and wrapping canonical
 * spec markers.
 */
export function wrapCanonicalSpec(markdown: string): WrappedCanonicalSpec {
  let sanitized = markdown;
  for (let pass = 0; pass < MAX_MARKER_STRIP_PASSES; pass += 1) {
    const next = sanitized
      .replace(EMBEDDED_STATE_COMMENT_RE, "")
      .replace(EMBEDDED_SPEC_MARKER_RE, "");
    if (next === sanitized) {
      break;
    }
    sanitized = next;
  }
  if (
    /<!--\s*(?:ecc-pipeline-state:v1|ecc-spec-(?:start|end)\s*-->)/.test(
      sanitized,
    )
  ) {
    sanitized = sanitized.replace(/<!--/g, "").replace(/-->/g, "");
  }
  const canonicalSpec = sanitized.trim();
  const planSha256 = sha256Hex(canonicalSpec);
  const wrapped = `${SPEC_START_MARKER}\n${canonicalSpec}\n${SPEC_END_MARKER}`;
  return { wrapped, canonicalSpec, planSha256 };
}

export interface ExtractedCanonicalSpec {
  canonicalSpec: string;
  planSha256: string;
}

export function extractCanonicalSpec(body: string): ExtractedCanonicalSpec | null {
  const startIdx = body.indexOf(SPEC_START_MARKER);
  if (startIdx === -1) {
    return null;
  }
  const contentStart = startIdx + SPEC_START_MARKER.length;
  const endIdx = body.indexOf(SPEC_END_MARKER, contentStart);
  if (endIdx === -1) {
    return null;
  }
  const canonicalSpec = body.slice(contentStart, endIdx).trim();
  return {
    canonicalSpec,
    planSha256: sha256Hex(canonicalSpec),
  };
}

export function serializePipelineStateComment(state: PipelineStateV1): string {
  const validated = PipelineStateSchema.parse(state);
  return `<!-- ecc-pipeline-state:v1 ${JSON.stringify(validated)} -->`;
}

export interface GitHubCommentLike {
  body?: string | null;
  user?: {
    login?: string | null;
    type?: string | null;
  } | null;
}

export interface TrustedStateOptions {
  appSlug?: string;
}

/**
 * Extracts the latest valid `ecc.pipeline.state.v1` block authored strictly by
 * an allowlisted bot account (`github-actions[bot]` or `${appSlug}[bot]`).
 * For `PLAN_READY`, fails closed (`null`) if canonical spec `planSha256` does not match.
 */
export function extractTrustedPipelineState(
  comments: readonly GitHubCommentLike[],
  options?: TrustedStateOptions,
): PipelineStateV1 | null {
  const appSlug = options?.appSlug ?? "ecc-automation";
  const allowedLogins = new Set(["github-actions[bot]", `${appSlug}[bot]`]);

  let latestState: PipelineStateV1 | null = null;
  let latestCommentBody = "";

  for (const comment of comments) {
    if (
      comment.user?.type !== "Bot" ||
      typeof comment.user.login !== "string" ||
      !allowedLogins.has(comment.user.login) ||
      typeof comment.body !== "string"
    ) {
      continue;
    }

    STATE_BLOCK_RE.lastIndex = 0;
    let match: RegExpExecArray | null = STATE_BLOCK_RE.exec(comment.body);
    while (match !== null) {
      const rawJson = match[1]?.trim() ?? "";
      try {
        const parsedJson: unknown = JSON.parse(rawJson);
        const result = PipelineStateSchema.safeParse(parsedJson);
        if (result.success) {
          latestState = result.data;
          latestCommentBody = comment.body;
        }
      } catch {
        // Ignore malformed JSON blocks in comments
      }
      match = STATE_BLOCK_RE.exec(comment.body);
    }
  }

  if (latestState === null) {
    return null;
  }

  if (latestState.stage === "PLAN_READY") {
    if (!latestState.planSha256) {
      return null;
    }
    const extracted = extractCanonicalSpec(latestCommentBody);
    if (!extracted || extracted.planSha256 !== latestState.planSha256) {
      return null;
    }
  }

  return latestState;
}

/**
 * Computes a deterministic normalized SHA-256 hash of CI failure logs so
 * identical errors across retries trigger the stall circuit breaker despite
 * timestamp, PID, duration, or ephemeral temp-path differences.
 */
export function computeErrorHash(failureLog: string): string {
  const normalized = failureLog
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<TS>")
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<TIME>")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/gi, "<DUR>")
    .replace(/0x[0-9a-f]+/gi, "<HEX>")
    .replace(/\/tmp\/[A-Za-z0-9._/-]+/g, "<TMP>")
    .replace(/\bpid[=:\s]+\d+\b/gi, "pid=<PID>")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  return sha256Hex(normalized);
}

export type ReceiptDigestFields = Omit<TelemetryReceiptV1, "digestSha256">;

export function computeReceiptDigest(fields: ReceiptDigestFields): string {
  const canonical = JSON.stringify({
    costUsd: fields.costUsd,
    repository: fields.repository,
    requestId: fields.requestId,
    runId: fields.runId,
    tier: fields.tier,
    timestamp: fields.timestamp,
  });
  return sha256Hex(canonical);
}
