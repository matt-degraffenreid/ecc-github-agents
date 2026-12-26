import {
  type FindingSeverity,
  type FindingV1,
  VerdictSchema,
  type VerdictV1,
} from "../schemas/index.js";

export const REFUTE_MIN_CONFIDENCE = 0.8;

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = Object.freeze({
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
});

export function normalizeSnippet(snippet: string): string {
  return snippet.replace(/\s+/g, " ").trim().toLowerCase();
}

export function findingDedupKey(
  finding: Pick<FindingV1, "file" | "evidence">,
): string {
  return `${finding.file.trim().toLowerCase()}::${normalizeSnippet(finding.evidence)}`;
}

/**
 * Collapses duplicate findings by normalized `${file.toLowerCase()}::${normalizeSnippet(evidence)}`,
 * retaining the highest severity and the sorted union of contributing `dimensions`.
 */
export function deduplicateFindings(
  findings: readonly FindingV1[],
): FindingV1[] {
  const byKey = new Map<string, FindingV1>();

  for (const finding of findings) {
    const key = findingDedupKey(finding);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        ...finding,
        dimensions: [...new Set(finding.dimensions)].sort(),
      });
      continue;
    }

    const incomingHigher =
      SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.severity];
    const primary = incomingHigher ? finding : existing;
    const secondary = incomingHigher ? existing : finding;

    const mergedDims = [
      ...new Set([...existing.dimensions, ...finding.dimensions]),
    ].sort();

    const merged: FindingV1 = {
      id: primary.id,
      severity: primary.severity,
      file: primary.file,
      title: primary.title,
      evidence: primary.evidence,
      dimensions: mergedDims,
    };

    const line = primary.line ?? secondary.line;
    if (line !== undefined) {
      merged.line = line;
    }
    const proof =
      primary.proof && primary.proof.trim().length > 0
        ? primary.proof
        : secondary.proof;
    if (proof !== undefined) {
      merged.proof = proof;
    }
    const fix =
      primary.fix && primary.fix.trim().length > 0
        ? primary.fix
        : secondary.fix;
    if (fix !== undefined) {
      merged.fix = fix;
    }

    byKey.set(key, merged);
  }

  return [...byKey.values()].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

export type SkepticStatus = "confirmed" | "unverified" | "uncertain" | "refuted";

export interface SkepticResult {
  findingId: string;
  status: SkepticStatus;
  confidence: number;
  reason?: string;
}

export interface SynthesizeVerdictInput {
  findings: readonly FindingV1[];
  skepticResults?: readonly SkepticResult[];
  expectedDimensions: readonly string[];
  failedDimensions?: readonly string[];
  missingDimensions?: readonly string[];
  totalCostUsd: number;
  refuteMinConfidence?: number;
  error?: string;
}

/**
 * Deduplicates findings and synthesizes a fail-closed PR verdict:
 * - Only `refuted` skeptic verdicts with `confidence >= refuteMinConfidence` (default `0.8`)
 *   remove a `CRITICAL`/`HIGH` finding from `blocking`.
 * - Missing skeptic verdicts, `confirmed`, `unverified`, `uncertain`, or sub-threshold
 *   `refuted` verdicts remain in `blocking`.
 * - Any failed or missing expected dimension forces `incomplete: true` and
 *   `verdict: "CHANGES_REQUESTED"`.
 */
export function dedupAndSynthesizeVerdict(
  input: SynthesizeVerdictInput,
): VerdictV1 {
  const threshold = input.refuteMinConfidence ?? REFUTE_MIN_CONFIDENCE;
  const deduped = deduplicateFindings(input.findings);

  const skepticById = new Map<string, SkepticResult>();
  for (const res of input.skepticResults ?? []) {
    skepticById.set(res.findingId, res);
  }

  const blocking: FindingV1[] = [];
  const advisory: FindingV1[] = [];
  let confirmed = 0;
  let unverified = 0;
  let uncertain = 0;
  let refuted = 0;

  for (const finding of deduped) {
    if (finding.severity === "MEDIUM" || finding.severity === "LOW") {
      advisory.push(finding);
      continue;
    }

    const skeptic = skepticById.get(finding.id);
    if (!skeptic) {
      unverified += 1;
      blocking.push(finding);
      continue;
    }

    if (
      skeptic.status === "refuted" &&
      Number.isFinite(skeptic.confidence) &&
      skeptic.confidence >= threshold
    ) {
      refuted += 1;
      continue;
    }

    if (skeptic.status === "confirmed") {
      confirmed += 1;
    } else if (skeptic.status === "unverified") {
      unverified += 1;
    } else {
      // "uncertain" OR "refuted" with confidence < threshold -> fail-closed
      uncertain += 1;
    }
    blocking.push(finding);
  }

  const failedSet = new Set<string>([
    ...(input.failedDimensions ?? []),
    ...(input.missingDimensions ?? []),
  ]);
  const incomplete = failedSet.size > 0;
  const verdict =
    blocking.length > 0 || incomplete ? "CHANGES_REQUESTED" : "CLEAN";

  const candidate: VerdictV1 = {
    verdict,
    incomplete,
    blocking,
    advisory,
    stats: {
      dimensions: input.expectedDimensions.length,
      failed: failedSet.size,
      raw: input.findings.length,
      unique: deduped.length,
      confirmed,
      unverified,
      uncertain,
      refuted,
    },
    totalCostUsd:
      Number.isFinite(input.totalCostUsd) && input.totalCostUsd >= 0
        ? Math.round(input.totalCostUsd * 1_000_000) / 1_000_000
        : 0,
    ...(input.error !== undefined ? { error: input.error } : {}),
  };

  return VerdictSchema.parse(candidate);
}
