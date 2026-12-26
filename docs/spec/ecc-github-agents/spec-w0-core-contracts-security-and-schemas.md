# SDD Specification — Wave 0: Core Contracts, Security Guards & Shared Schemas (`W0-S1`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (existing governance: `LICENSE`, `NOTICE`, `.gitignore`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`; net-new files: `package.json` [new], `package-lock.json` [new], `tsconfig.base.json` [new], `eslint.config.mjs` [new], `.npmrc` [new], `packages/core/package.json` [new], `packages/core/tsconfig.json` [new], `packages/gateway/package.json` [new], `packages/gateway/tsconfig.json` [new], `packages/gateway/src/index.ts` [new], `packages/cli/package.json` [new], `packages/cli/tsconfig.json` [new], `packages/cli/src/index.ts` [new], `packages/core/src/index.ts` [new], `packages/core/src/schemas/index.ts` [new], `packages/core/src/security/workflow-validator.ts` [new], `packages/core/src/security/unicode-safety.ts` [new], `packages/core/src/security/config-protection.ts` [new], `packages/core/src/security/secret-redactor.ts` [new], `packages/core/src/security/path-guard.ts` [new], `packages/core/src/state/pipeline-state.ts` [new], `packages/core/src/review/diff-context.ts` [new], `packages/core/src/review/dedup-verdict.ts` [new], `packages/core/src/routing/bm25-router.ts` [new], `packages/core/src/routing/stack-detect.ts` [new], `packages/core/src/logging/structured-logger.ts` [new], `packages/core/test/*.test.ts` [new], `scripts/sanitize-check.sh` [new], `fixtures/**` [new])
- **Placement:** Wave `0` — Spec `W0-S1` of `1` (Serial Foundation — Lane 0)
- **Upstream Dependencies:** None
- **Downstream Dependents:** [spec-w1-oidc-llm-gateway.md](./spec-w1-oidc-llm-gateway.md), [spec-w1-ecc-ci-runtime-and-sdk.md](./spec-w1-ecc-ci-runtime-and-sdk.md), [spec-w1-reusable-workflows-actions-and-templates.md](./spec-w1-reusable-workflows-actions-and-templates.md)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `ecc-github-agents` currently holds only the OSS governance scaffold (`LICENSE`, `NOTICE`, `.gitignore`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`) and lacks a Node/TypeScript workspace, shared schemas, deterministic security validators, and public-repo sanitization script (`package.json` [new], `packages/core/src/index.ts` [new], `scripts/sanitize-check.sh` [new]).
- Upstream npm package `ecc-universal@2.2.3` is missing four pipeline-critical upstream files (`scripts/ci/validate-workflow-security.js`, `scripts/ci/check-unicode-safety.js`, `workflows/orch-review.workflow.js`, `config/project-stack-mappings.json`). Importing `ecc-universal` directly fails to supply those four deterministic gates.
- Without a single shared contract package, sibling components (`gateway`, `cli`, GitHub Actions) drift in JSON schemas, secret-redaction regexes, `planSha256` hashing, and config-protection rules.

### Why It Is a Problem
- Schema or redaction drift between CI runners, workflows, and the LLM Gateway creates silent authorization bypasses, broken wire contracts ("Green Fakes, Broken Shell"), and secret leakage in public repositories.
- Native addons (`node-gyp`) fail under ECC's mandatory `npm ci --ignore-scripts` security rule.

### Who Is Affected
- **Downstream Wave 1–3 Lanes (`gateway`, `cli`, `workflows`, `e2e`):** Require frozen TypeScript types, Zod validators, and security guards before concurrent implementation begins.
- **External OSS Consumers:** Require an importable `@ecc-github-agents/core` library with zero native binary dependencies and deterministic fail-closed checks.

---

## 2. Scope

### In Scope
- Create root npm workspace scaffolding (`package.json` [new], `tsconfig.base.json` [new], `eslint.config.mjs` [new], `.npmrc` [new], `package-lock.json` [new]) PLUS upfront workspace manifests (`packages/core/package.json` [new], `packages/core/tsconfig.json` [new], `packages/gateway/package.json` [new], `packages/gateway/tsconfig.json` [new], `packages/cli/package.json` [new], `packages/cli/tsconfig.json` [new]) and minimal `export {};` stubs (`packages/gateway/src/index.ts` [new], `packages/cli/src/index.ts` [new]), pinning all pure-JS dependencies (`zod`, `js-yaml`, `jose`, `typescript`, `eslint`, `@eslint/js`, `typescript-eslint`, `c8`, `@types/node`, `@types/js-yaml`) and workspace links in `package-lock.json` upfront so `npm ci --ignore-scripts` stays valid across Waves `0`–`3` without Wave 1 lanes touching manifests or lockfiles.
- Implement `@ecc-github-agents/core` (`packages/core/**` [new]) as strict ESM TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `NodeNext`):
  - **Schemas (`schemas/index.ts`):** `ecc.pipeline.state.v1`, `ecc.memory.v1`, `ecc.state-store.v1`, `FINDINGS_SCHEMA` (enforcing non-empty `proof` on `CRITICAL`/`HIGH`), `VERDICT_SCHEMA`, `GatewayRequestSchema`, `GatewayResponseSchema`, `TelemetryReceiptSchema`, `RedManifestSchema`.
  - **10-Rule Workflow Security Validator (`security/workflow-validator.ts`):** Full parity with ECC `validate-workflow-security.js` rules 1–10.
  - **Unicode & BiDi Scanner (`security/unicode-safety.ts`):** Blocks `\u0000-\u0008`, `\u000B`, `\u000C`, `\u000E-\u001F`, `\u007F-\u009F`, `\u200B-\u200F`, `\u202A-\u202E`, `\u2060-\u2069`, `\uFEFF` and provides deterministic `stripUnsafeUnicode()`.
  - **Config-Protection & Anti-Skip-Test Guard (`security/config-protection.ts`):** Root-anchored protected paths (`.git/`, `.github/workflows/`, `.github/CODEOWNERS`, `.agentshield/`, `hooks/`), complete ECC `config-protection.js` basenames at any depth, symlink rejection, and skipped-test detection (`it.skip`, `test.skip`, `describe.skip`, `xit(`, `xtest(`, `xdescribe(`, `pytest.mark.skip`, `t.Skip(`).
  - **Dual-Quote Secret Redactor (`security/secret-redactor.ts`):** Scrubs GitHub tokens, provider keys, AWS access keys, PEM private key headers, `Bearer` headers, `Authorization`/`Cookie` values, `?key=`/`?access_token=` params, and both `"secret":` / `'secret':` forms.
  - **Path Boundary Guard (`security/path-guard.ts`):** Resolves canonical paths, enforces `resolved.startsWith(root + path.sep)` (or exact root), rejects `..`, null bytes, and symlinks outside boundary.
  - **Pipeline State & `planSha256` Parser (`state/pipeline-state.ts`):** Extracts bot-authenticated `<!-- ecc-pipeline-state:v1 {...} -->`, strips model-spoofed markers, validates canonical `<!-- ecc-spec-start/end -->` UTF-8 SHA-256 digest, and computes normalized `errorHash`.
  - **Review Diff Indexer & Dedup/Verdict Engine (`review/diff-context.ts`, `review/dedup-verdict.ts`):** Hunk RIGHT-line indexer, `EXT_TO_AGENT` (`20` keys), `SECURITY_TRIGGER`, `DB_TRIGGER`, `file::evidence` deduplication, `REFUTE_MIN_CONFIDENCE = 0.8` fail-closed verdict synthesizer.
  - **Deterministic `lean@1` BM25 Skill Router & Stack Detector (`routing/bm25-router.ts`, `routing/stack-detect.ts`):** `ROUTING_POLICY_VERSION = 13` parameters (`MAX_CANDIDATES=5`, `MAX_SELECTED=8`, `MAX_CONTEXT_BYTES=32000`, `AUTO_ADMIT_MIN_BM25=20`, `MIN_TERMS=3`, `MARGIN=1.5`, `MIN_ANCHOR_TERMS=1`) and deterministic `project-stack-mappings` detection.
  - **Structured JSON Logger (`logging/structured-logger.ts`):** Single-line JSON stdout/stderr logger with level filtering, secret redaction, zero ANSI codes, and never logging raw payload dumps.
- Implement zero-dependency `scripts/sanitize-check.sh` [new] and golden positive/negative `fixtures/**` [new] covering all 10 workflow rules, BiDi payloads, config-protection bypasses, and schema edge cases.

### Out of Scope
- HTTP server runtime, OIDC JWKS fetching, and LLM provider clients (deferred to `W1-S1`).
- CLI command runners and repo scaffolding (`ecc-ci init`) (deferred to `W1-S2`).
- Production `.github/workflows/*.yml`, Composite Actions, Dockerfiles, and E2E suites (deferred to `W1-S3`–`W3-S1`).

---

## 3. User Flows

### Flow 1 — Downstream Package Imports Core Contracts
1. **Entry Point:** `packages/gateway`, `packages/cli`, or an external npm consumer imports `@ecc-github-agents/core`.
2. **Action:** Caller invokes exported Zod schemas (`PipelineStateSchema.safeParse(...)`) or pure validators (`validateWorkflowSecurity(yamlText, filePath)`).
3. **Outcome:** Deterministic typed result (`{ ok: true, data }` or `{ ok: false, violations }`) with zero global side effects, zero network calls, and zero stdout noise.

### Flow 2 — Maintainer Runs OSS Sanitization Gate
1. **Entry Point:** Developer or CI invokes `bash scripts/sanitize-check.sh`.
2. **Action:** Script enumerates tracked files via `git ls-files -z` (excluding explicit test fixture paths annotated with `sanitize-allow`) and scans for secrets, internal tracker IDs, corporate hostnames, hardcoded personal home paths, and non-example emails.
3. **Outcome:** Exits `0` with `SANITIZE_OK` when clean; exits `1` printing `file:line:rule` (never printing matched secret values) on any violation.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **`@ecc-github-agents/core` Validators** | Pure functions ready on import; zero background handles | Synchronous/bounded parsing over input buffer (`<= 2 MB`) | Returns `{ ok: false, violations: Violation[] }` with rule ID, file, line, remediation; never throws raw stack traces on malformed user YAML/JSON | Empty file list or empty diff returns `{ ok: true, violations: [] }` or `{ dimensions: baseDimensions }` | Returns `{ ok: true, data }` with validated typed payload |
| **`scripts/sanitize-check.sh`** | Executable Bash script (`0755`), zero external dependencies | Streams `git ls-files -z` files sequentially | Exits `1` listing `file:line:RULE_ID` (redacted; never prints secret text) | Repo with zero tracked files prints warning and exits `0` | Prints `SANITIZE_OK scanned=<N>` and exits `0` |
| **Structured JSON Logger** | Inactive unless instantiated; libraries never attach global console hooks | Formats structured JSON line with redactor pass | Maps internal error objects to `{ level: "error", code, message }` without credential fields | Omitted optional metadata fields render absent rather than `undefined` strings | Emits single newline-delimited UTF-8 JSON record with zero ANSI codes |

---

## 5. Business Logic

1. **10-Rule Workflow Security Validation (`validateWorkflowSecurity`):**
   - `IF` YAML fails `js-yaml` `JSON_SCHEMA` safe parse `-> THEN` return `WF00_INVALID_YAML` violation and fail closed.
   - `IF` workflow declares `on.pull_request_target` `-> THEN` emit `WF02_NO_PULL_REQUEST_TARGET`.
   - `IF` workflow uses `workflow_run` AND interpolates `github.event.workflow_run.head_*` or `pull_requests[0].head.*` in `actions/checkout` `-> THEN` emit `WF01_WORKFLOW_RUN_HEAD_CHECKOUT`.
   - `IF` any `actions/checkout` omits `with.persist-credentials: false` `-> THEN` emit `WF03_PERSIST_CREDENTIALS`.
   - `IF` top-level `permissions` declares `id-token: write` `-> THEN` emit `WF04_TOP_LEVEL_ID_TOKEN`.
   - `IF` any `run:` step executes `npm ci`/`npm install` without `--ignore-scripts` (or `pnpm`/`bun` without `--ignore-scripts`, `yarn` without `--mode=skip-build`) `-> THEN` emit `WF05_UNSAFE_INSTALL`.
   - `IF` any step references `actions/cache` `-> THEN` emit `WF06_BANNED_ACTIONS_CACHE`.
   - `IF` any `run:` step executes `npm audit` without `npm audit signatures` in the same workflow `-> THEN` emit `WF07_AUDIT_SIGNATURES`.
   - `IF` any external `uses:` target (`owner/repo@ref` or `owner/repo/path@ref`, including composite actions and reusable workflows) is not pinned to a 40-char lowercase hex SHA (`@[0-9a-f]{40}`) and is not a local `./` action `-> THEN` emit `WF08_UNPINNED_ACTION`.
   - `IF` any `run:` script interpolates untrusted GitHub contexts (`github.event.issue.title|body`, `github.event.pull_request.title|body|head.ref`, `github.event.comment.body`, `github.head_ref`) directly via `${{ ... }}` `-> THEN` emit `WF09_UNTRUSTED_SHELL_INTERP`.
   - `IF` any `docker run` omits `--user`, `--cap-drop=ALL`, or `--security-opt=no-new-privileges` OR file contains unsafe BiDi/control characters `-> THEN` emit `WF10_CONTAINER_OR_UNICODE`.
2. **Adversarial Review Findings & Skeptic Verdict (`dedupAndSynthesizeVerdict`):**
   - `IF` any finding has `severity` in `["CRITICAL", "HIGH"]` AND `proof.trim().length === 0` `-> THEN` reject finding via `FINDINGS_SCHEMA` (`invalid_proof`).
   - Collapse duplicate findings by normalized key `${file.toLowerCase()}::${normalizeSnippet(evidence)}`, retaining highest severity and union of `dimensions`.
   - `IF` skeptic verdict is `refuted` AND `confidence >= 0.8` `-> THEN` exclude from `blocking` and increment `stats.refuted`.
   - `IF` skeptic verdict is `confirmed` OR `unverified` OR `uncertain` OR (`refuted` AND `confidence < 0.8`) `-> THEN` retain in `blocking` (fail-closed).
   - `IF` `blocking.length > 0` OR `failedDimensions.length > 0` OR `missingDimensions.length > 0` `-> THEN` emit `verdict: "CHANGES_REQUESTED"` and `incomplete: failedDimensions.length > 0 || missingDimensions.length > 0`; `ELSE` `-> THEN` emit `verdict: "CLEAN"`.
3. **Config-Protection & Path Guard Validation Precedence:**
   - Execute checks strictly in order: (1) null-byte & length bounds, (2) `path.resolve` boundary containment with trailing `path.sep`, (3) `lstatSync` symlink rejection, (4) root-anchored protected directory regex, (5) ECC `config-protection.js` basename regex at any depth, (6) diff + untracked skipped-test scan.
4. **BM25 `lean@1` Skill Routing (`selectSkills`):**
   - `IF` query token count `< 3` (`MIN_TERMS`) `-> THEN` return `[]` (zero injected context).
   - `IF` top candidate score `< 20` (`AUTO_ADMIT_MIN_BM25`) OR anchor match count `< 1` (`MIN_ANCHOR_TERMS`) `-> THEN` exclude candidate; cap selected list at `<= 8` skills (`MAX_SELECTED`) and cumulative UTF-8 bytes `<= 32000` (`MAX_CONTEXT_BYTES`).
5. **Bot-Authenticated State & `planSha256` Extraction (`extractTrustedPipelineState`):**
   - `IF` comment author `user.type !== "Bot"` OR `user.login` not in `["github-actions[bot]", "${appSlug}[bot]"]` `-> THEN` ignore comment completely.
   - Parse the final valid `<!-- ecc-pipeline-state:v1 {...} -->` JSON block in `try/catch`; when `stage === "PLAN_READY"`, compute `sha256(utf8(specBody.trim()))` between canonical `<!-- ecc-spec-start -->` and `<!-- ecc-spec-end -->` markers and return `null` on mismatch.

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | Malformed YAML, YAML anchors/billion-laughs alias bomb, or binary file passed to `validateWorkflowSecurity` | Rejects inputs `> 1 MB` immediately with `WF00_SIZE_EXCEEDED`; parses with `js-yaml` `JSON_SCHEMA` without custom tags and returns structured `WF00_INVALID_YAML` violation. |
| `EC-02` | Nested `.eslintrc.json` inside `packages/sub/.eslintrc.json` or `.env.production` created by agent | `PROTECTED_BASENAME_RE` evaluates `path.basename(fp)` at every directory depth and blocks the file regardless of subdirectory nesting. |
| `EC-03` | Path traversal prefix collision (`/workspace-evil/file.ts` tested against `/workspace`) | `assertPathWithinRoot` enforces `resolved === root || resolved.startsWith(root + path.sep)` and rejects `/workspace-evil/file.ts` with `PATH_OUTSIDE_ROOT`. |
| `EC-04` | Symlink inside `.ecc/memory/team/mem_abc.md` pointing to `/etc/passwd` | `lstatSync` detects `isSymbolicLink()` before reading contents and rejects with `SYMLINK_FORBIDDEN`. |
| `EC-05` | Model emits spoofed `<!-- ecc-pipeline-state:v1 ... -->` or `<!-- ecc-spec-end -->` inside RFC markdown | `wrapCanonicalSpec()` strips all embedded spec/state HTML comments before hashing `planSha256` and wrapping canonical markers. |
| `EC-06` | Unset vs. empty-string `""` `ECC_LOG_LEVEL` or `ECC_APP_SLUG` | Unset uses defaults (`info`, `ecc-automation`); explicit empty string `""` fails validation in strict config parsers or falls back deterministically per Section 7.1 table. |
| `EC-07` | Non-finite numeric cost (`NaN`, `Infinity`, `-0.01`) in `ecc.pipeline.state.v1` | `PipelineStateSchema` enforces `z.number().finite().nonnegative()` and rejects non-finite or negative values. |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `ECC_LOG_LEVEL` | `debug \| info \| warn \| error` | `info` | Treated as invalid -> defaults to `info` with startup warning | `No` |
| `ECC_APP_SLUG` | `^[a-z0-9][a-z0-9-]{0,38}$` | `ecc-automation` | Fails config validation (`INVALID_APP_SLUG`) | `No` |
| `ECC_MAX_DIFF_BYTES` | Integer `1000..500000` | `120000` | Fails config validation (`INVALID_INT`) | `No` |
| `ECC_REFUTE_MIN_CONFIDENCE` | Finite float `0.5..1.0` | `0.8` | Fails config validation (`INVALID_CONFIDENCE`) | `No` |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// Canonical Core Schemas (packages/core/src/schemas/index.ts)
PipelineStateV1 {
  schemaVersion: "ecc.pipeline.state.v1",
  stage: "TRIAGE" | "NEEDS_INFO" | "PLAN_READY" | "APPROVED_FOR_IMPLEMENTATION"
       | "PR_OPEN" | "SELF_HEALING" | "ESCALATED",
  issueNumber: integer >= 1,
  prNumber?: integer >= 1,
  branch?: string matching /^agent\/issue-\d+$/,
  blastRadiusTier?: "trivial" | "small" | "standard" | "large",
  planSha256?: 64-char lowercase hex,
  approvedBy?: string,
  healAttempts: integer >= 0,
  lastErrorHash?: string,
  cumulativeCostUsd: finite number >= 0,
  updatedAt: ISO-8601 UTC timestamp
}

MemoryEntryV1 {
  schemaVersion: "ecc.memory.v1",
  id: /^mem_[a-z0-9][a-z0-9_-]{2,127}$/,
  scope: "team",
  trust: "unreviewed",
  kind: "context" | "decision" | "fact" | "handoff" | "lesson" | "note" | "preference" | "runbook",
  title: string (1..160 chars, zero BiDi/control chars),
  body: string (1..16000 chars, zero BiDi/control chars, zero secrets),
  sourceCommitSha: 40-char hex
}

FindingV1 {
  id: string, severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW",
  file: string, line?: integer >= 1, title: string, evidence: string,
  proof?: string (REQUIRED non-empty when severity in ["CRITICAL","HIGH"]),
  fix?: string, dimensions: string[]
}

VerdictV1 {
  verdict: "CHANGES_REQUESTED" | "CLEAN",
  incomplete: boolean,
  blocking: FindingV1[], advisory: FindingV1[],
  stats: { dimensions, failed, raw, unique, confirmed, unverified, uncertain, refuted },
  totalCostUsd: finite number >= 0,
  error?: string
}

GatewayRequestV1 {
  runId: non-empty string,
  agent: non-empty string,
  tier: "fast" | "standard" | "reasoning",
  maxBudgetUsd: finite number > 0,
  maxTokens?: integer 1..32768,
  systemPrefix?: string (tagged cache_control: ephemeral when provider supports caching),
  messages: non-empty Array<{ role: "user" | "assistant" | "system", content: string }>,
  metadata?: { dimension?: string, issueNumber?: integer >= 1, prNumber?: integer >= 1 }
}

GatewayResponseV1 {
  requestId: non-empty string,
  provider: "anthropic" | "openai-compatible" | "vertex-anthropic" | "bedrock-anthropic" | "mock",
  model: non-empty string,
  content: string,
  usage: { inputTokens: integer >= 0, cachedInputTokens: integer >= 0, outputTokens: integer >= 0 },
  costUsd: finite number >= 0,
  redactionCount: integer >= 0,
  receipt: TelemetryReceiptV1
}

TelemetryReceiptV1 {
  requestId: non-empty string,
  runId: non-empty string,
  repository: non-empty string,
  tier: "fast" | "standard" | "reasoning",
  costUsd: finite number >= 0,
  timestamp: ISO-8601 UTC timestamp,
  digestSha256: 64-char lowercase hex
}

RedManifestV1 {
  testFiles: non-empty string[],
  planTasks: Array<{ task: string, testFile: string }>
}
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **Untrusted Workflow / PR File Input** | `validateWorkflowSecurity`, `scanUnicodeSafety`, `checkConfigProtection` | Pure read-only static parsing; zero code execution (`eval`, `vm`, shell) | Fail-closed violation array; caller exits non-zero |
| **Untrusted Issue/PR Comment Author** | `extractTrustedPipelineState` | Strict allowlist `user.type === "Bot"` AND `user.login in ["github-actions[bot]", "${appSlug}[bot]"]` | Comment ignored silently; never trusted for state or Gate 1 |
| **Workspace File Writer / Guard Caller** | `assertPathWithinRoot` | Canonical `path.resolve` + trailing `path.sep` check + `lstatSync` symlink ban | Throws typed `PathGuardError` (`PATH_OUTSIDE_ROOT` / `SYMLINK_FORBIDDEN`) |

---

## 9. Acceptance Criteria

1. **`AC-W0-01` (Safe Workspace Install & Strict Build):** `npm ci --ignore-scripts && npm run build && npm run typecheck && npm run lint` exits `0` with zero native addon builds and zero TypeScript/ESLint errors.
2. **`AC-W0-02` (10-Rule Workflow Validator Parity):** Unit tests in `packages/core/test/workflow-validator.test.ts` prove every rule `WF01`–`WF10` fails closed on negative fixtures in `fixtures/workflows/invalid/` and passes on valid fixtures (`0` violations).
3. **`AC-W0-03` (Security Verification — Path, Unicode, Config-Protection & Secret Redaction):** Unit tests prove: (a) `/root-evil` fails `assertPathWithinRoot("/root")`, (b) symlinks fail `lstatSync`, (c) BiDi `\u202E` and zero-width `\u200B` are blocked, (d) nested `packages/a/.eslintrc.json` and `it.skip(` are blocked, (e) dual-quote secret redaction scrubs `"api_key":`, `'api_key':`, `Bearer `, and `?access_token=` without leaking synthetic tokens in structured JSON logs.
4. **`AC-W0-04` (Skeptic Verdict & State Integrity):** Unit tests prove `CRITICAL`/`HIGH` without `proof` fails `FINDINGS_SCHEMA`, duplicate `file::evidence` findings collapse cleanly, skeptic `confidence: 0.79` stays blocking (fail-closed) while `0.80` refutes, missing dimension forces `incomplete: true` + `CHANGES_REQUESTED`, and forged non-bot `<!-- ecc-pipeline-state:v1 -->` comments are rejected.
5. **`AC-W0-05` (Coverage Floor & OSS Sanitizer):** `npm --workspace=@ecc-github-agents/core test` passes via `c8` with `>= 80%` lines, branches, functions, and statements, AND `bash scripts/sanitize-check.sh` exits `0`.

---

## 10. Validation Checklist

| # | Pre-Development Validation Gate | Status | Evidence / Anchor |
|---|---|---|---|
| 1 | Problem clearly defines today's gap, impact, and affected personas | **PASS** | Section 1 |
| 2 | Scope explicitly separates In Scope and Out of Scope | **PASS** | Section 2 |
| 3 | User Flows define entry points, actions, and concrete outcomes | **PASS** | Section 3 |
| 4 | All 5 UI / Operator States (`Default`, `Loading`, `Error`, `Empty`, `Success`) defined | **PASS** | Section 4 |
| 5 | Business Logic uses deterministic `IF -> THEN` rules or decision tables | **PASS** | Section 5 |
| 6 | Edge Cases cover invalid input, concurrency, resources, and failure/recovery | **PASS** | Section 6 |
| 7 | Data Structures specify types, defaults, wire formats, and storage keys | **PASS** | Section 7 |
| 8 | Permissions & Roles define caller auth and fail-closed rejection behavior | **PASS** | Section 8 |
| 9 | Acceptance Criteria are numbered, measurable, and empirically verified | **PASS** | Section 9 |
| 10 | Mechanical gate (`check_sdd_spec.py --strict --public-repo`) passes with `0E/0W` | **PASS** | Blind-Critic Log |

---

## Blind-Critic Validation Log

- **Initial Draft Completeness Score:** `7.6 / 10`
- **Findings Identified:**
  1. *(Security & Fail-Closed)* Initial draft did not specify YAML bomb size limits (`1 MB`) or path-prefix trailing separator checks (`/workspace-evil` bypass).
  2. *(Contract & Wire Parity)* Initial draft left `GatewayRequestV1`/`GatewayResponseV1` inside `packages/gateway`, risking wire drift with `packages/cli`.
  3. *(Toolchain & Hygiene)* Initial draft deferred root workspace dependencies to Wave 1 lanes, which would cause lockfile collisions across Lanes `1A`/`1B`/`1C`.
- **Refinements Applied:** Added `1 MB` YAML bound and `path-guard.ts` trailing-`path.sep` + `lstatSync` contract (Sections 2, 5, 6, 9), hoisted shared gateway wire schemas into `packages/core/src/schemas/index.ts` (Section 2, 7.2), and froze all pure-JS dependencies in Wave 0 root `package.json` / `package-lock.json` (Section 2).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.6 / 10`
- **Gate Verdict:** **`GO`**
