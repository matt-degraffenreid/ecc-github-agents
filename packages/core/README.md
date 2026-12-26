# `@ecc-github-agents/core`

Shared Zod schemas, deterministic security validators, anti-green-fake guards, BM25 `lean@1` skill routing, and state integrity utilities for `ecc-github-agents`.

Pure-JavaScript ESM package (`Node >= 22.0.0`, zero native `node-gyp` addons, compatible with `npm ci --ignore-scripts`).

## Installation

```bash
npm install --ignore-scripts @ecc-github-agents/core
```

## Key Exports

- **Canonical Schemas:** `PipelineStateSchema` (`ecc.pipeline.state.v1`), `MemoryEntrySchema` (`ecc.memory.v1`), `StateStoreLedgerRowSchema` (`ecc.state-store.v1`), `FindingSchema`, `FINDINGS_SCHEMA`, `DimensionFindingsArtifactSchema`, `VerdictSchema` (`VERDICT_SCHEMA`), `GatewayRequestSchema`, `GatewayResponseSchema`, `TelemetryReceiptSchema`, `RedManifestSchema`, `PlanOutputSchema`, `TelemetrySummarySchema`, `IssueInputSchema`, `ReviewContextSchema`, `ModelTierSchema`, `normalizeModelTier`, `loadCoreConfig`.
- **Workflow & Unicode Security:** `validateWorkflowSecurity` (10-rule `WF01`–`WF10` + `WF00` YAML/size validator), `scanUnicodeSafety`, `stripUnsafeUnicode`, `UNSAFE_UNICODE_RE`.
- **Containment & Anti-Green-Fake Guards:** `assertPathWithinRoot`, `PathGuardError`, `checkConfigProtection`, `isProtectedRepoPath`, `isProtectedConfigBasename`, `scanSkippedTests`, `PROTECTED_ROOT_PATHS`, `PROTECTED_CONFIG_BASENAMES`, `PROTECTED_CONFIG_PATTERNS`, `SKIPPED_TEST_PATTERNS`.
- **Secret Redaction & Structured Logging:** `redactSecrets`, `containsSecret`, `createLogger`.
- **Pipeline State Integrity:** `wrapCanonicalSpec`, `extractCanonicalSpec`, `serializePipelineStateComment`, `extractTrustedPipelineState`, `computeErrorHash`, `computeReceiptDigest`, `parseMemoryDocument`, `formatMemoryDocument`.
- **Review & Routing:** `indexDiffRightLines`, `selectReviewDimensions`, `EXT_TO_AGENT`, `SECURITY_TRIGGER`, `DB_TRIGGER`, `deduplicateFindings`, `dedupAndSynthesizeVerdict`, `REFUTE_MIN_CONFIDENCE`, `selectSkills`, `ROUTING_POLICY_VERSION`, `BM25_DEFAULTS`, `detectProjectStacks`, `PROJECT_STACK_MAPPINGS`.

## Usage Example

```ts
import {
  validateWorkflowSecurity,
  redactSecrets,
  dedupAndSynthesizeVerdict,
} from "@ecc-github-agents/core";

const workflowCheck = validateWorkflowSecurity(yamlSource, ".github/workflows/ci.yml");
if (!workflowCheck.ok) {
  throw new Error(JSON.stringify(workflowCheck.violations));
}

const { redacted, redactionCount } = redactSecrets(rawLog);
```

## Attribution & License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution, including `affaan-m/ECC` (`v2.2.3`, MIT License).
