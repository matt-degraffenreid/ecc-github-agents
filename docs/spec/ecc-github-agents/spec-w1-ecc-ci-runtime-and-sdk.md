# SDD Specification — Wave 1: `ecc-ci` Runtime CLI, Asset Loader & Importable SDK (`W1-S2`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (consumes `@ecc-github-agents/core` and pre-scaffolded `packages/cli/package.json` / `packages/cli/tsconfig.json` created in Wave `0`; Lane `1B` exclusively implements `packages/cli/src/index.ts` [new], `packages/cli/src/bin/ecc-ci.ts` [new], `packages/cli/src/client/gateway-client.ts` [new], `packages/cli/src/assets/ecc-asset-loader.ts` [new], `packages/cli/src/context/context-gate.ts` [new], `packages/cli/src/commands/static-gates.ts` [new], `packages/cli/src/commands/plan.ts` [new], `packages/cli/src/commands/tdd-red.ts` [new], `packages/cli/src/commands/tdd-green.ts` [new], `packages/cli/src/commands/build-fix.ts` [new], `packages/cli/src/commands/review-dimension.ts` [new], `packages/cli/src/commands/verify-findings.ts` [new], `packages/cli/src/commands/memory-compact.ts` [new], `packages/cli/src/commands/init.ts` [new], `packages/cli/test/*.test.ts` [new])
- **Placement:** Wave `1` — Spec `W1-S2` of `3` (Concurrent Lane `1B` — parallel with `W1-S1`, `W1-S3`)
- **Upstream Dependencies:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md)
- **Downstream Dependents:** [spec-w2-immutable-oci-containers.md](./spec-w2-immutable-oci-containers.md), [spec-w2-real-shell-e2e-and-chaos-suite.md](./spec-w2-real-shell-e2e-and-chaos-suite.md)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `packages/cli` [new] does not exist yet in `ecc-github-agents`.
- The four GitHub Actions workflows (`agent-plan`, `agent-tdd-implement`, `agent-review-pr`, `agent-memory-compact`) invoke eight container-side commands (`plan`, `tdd-red`, `tdd-green`, `build-fix`, `static-gates`, `review-dimension`, `verify-findings`, `memory-compact`), and external repositories adopting `ecc-github-agents` need a one-command scaffolder (`ecc-ci init`) plus a typed ESM SDK (`@ecc-github-agents/cli`).

### Why It Is a Problem
- Without a compiled, argv-safe, deterministic CLI implementing the exact `--flag` contracts and JSON output schemas expected by the workflows, the pipeline remains unexecutable documentation.
- Without `ecc-ci init`, downstream repositories have to hand-copy YAML templates and manually substitute action SHAs, gateway URLs, and image digests—introducing misconfigurations.

### Who Is Affected
- **GitHub Actions Workflows & OCI Runner (`W1-S3`, `W2-S1`):** Invoke `ecc-ci <subcommand>` inside non-root containers and parse exact output JSON artifacts.
- **External Repo Maintainers:** Run `npx @ecc-github-agents/cli init` or import `@ecc-github-agents/cli` programmatically to integrate ECC automation into existing projects.

---

## 2. Scope

### In Scope
- Implement `@ecc-github-agents/cli` (`packages/cli/**` [new]) exporting both a Node `22` CLI binary (`bin.ecc-ci` -> `dist/bin/ecc-ci.js`) and programmatic ESM APIs (`src/index.ts`).
- **9 Deterministic Subcommands:**
  1. `ecc-ci static-gates --repo <dir> [--json]`: Runs `@ecc-github-agents/core` 10-rule workflow security validator + Unicode BiDi scanner across `<dir>` with zero network access; exits `0` on `0` violations, `1` on any violation.
  2. `ecc-ci plan --repo <dir> --issue-json <file> --out-plan <file> --out-telemetry <file>`: Read-only repo tree/symbol inspection (`Read`/`Grep`/`Glob` semantics, zero repo writes), `lean@1` BM25 skill routing, gateway call (`reasoning` or `standard` tier), outputs schema-validated `plan_output.json` + `telemetry.json`.
  3. `ecc-ci tdd-red --repo <dir> --spec <file> --out-manifest <file> --out-telemetry <file>`: Invokes gateway (`standard` tier), applies strictly test-file-scoped writes verified by `assertPathWithinRoot` + `checkConfigProtection`, emits `red_manifest.json` (`{ testFiles: [...] }`) + `telemetry_red.json`.
  4. `ecc-ci tdd-green --repo <dir> --spec <file> --red-manifest <file> --out-telemetry <file>`: Applies minimal implementation edits within workspace root (blocking protected paths, config basenames, symlinks, and skipped tests), emits `telemetry_green.json`.
  5. `ecc-ci build-fix --repo <dir> --failure-log <file> --out-telemetry <file>`: Generates bounded minimal patch from sanitized CI failure digest (blocking protected paths and skipped tests), emits `telemetry_heal.json`.
  6. `ecc-ci review-dimension --context <file> --rules-dir <dir> --out <file> [--dimension <key>] [--agent <name>]`: Strictly zero tool execution (`ECC_ALLOWED_TOOLS=NONE`), reads dimension/agent from CLI flags or `ECC_DIMENSION_KEY`/`ECC_AGENT` env vars, reads sanitized `context.json` + trusted default-branch `rules/` overlay, validates model response against `FINDINGS_SCHEMA` (enforcing `proof` on `CRITICAL`/`HIGH`), writes `findings.json` (on error writes `{ ok: false, error, findings: [], costUsd: 0 }`).
  7. `ecc-ci verify-findings --barrier-dir <dir> --out <file>`: Loads `context.json` and all expected `findings.json` artifacts, deduplicates by `file::evidence`, verifies unique `CRITICAL`/`HIGH` findings via `reasoning`-tier skeptic (`VERDICT_SCHEMA`, `ECC_REFUTE_MIN_CONFIDENCE` default `0.8`), synthesizes fail-closed `verdict.json`.
  8. `ecc-ci memory-compact --diff <file> --memory-dir <dir> --enforce-schema ecc.memory.v1 [--commit-sha <40-hex>]`: Invokes `fast`-tier observer, binds `sourceCommitSha` from `--commit-sha` or `ECC_COMMIT_SHA` (failing closed if absent or not 40-char hex), validates generated `mem_*.md` files against `MemoryEntryV1` (`trust: "unreviewed"`, zero BiDi, zero secrets, zero symlinks), writes strictly inside `--memory-dir`.
  9. `ecc-ci init --target <dir> [--preset minimal|review-only|full] [--gateway-url <url>] [--image <digest>] [--ref <40-char-sha>] [--dry-run]`: Scaffolds thin SHA-pinned caller workflows and `.ecc/config.json` into a target consumer repository without overwriting existing user files unless `--force` is passed.
- **Asset Loader (`assets/ecc-asset-loader.ts`):** Loads agents/skills/rules/manifests from `ECC_ASSETS_DIR` when present (e.g., `ecc-universal@2.2.3` inside OCI image) and falls back cleanly to built-in core prompts/rules when running standalone via `npm` without bundled `ecc-universal`.
- **Context Gate (`context/context-gate.ts`):** Enforces `ECC_CONTEXT_GATE_MODE=enforce` (`>= 90%` checkpoint warning + truncation guard, `>= 96%` hard stop with exit `2` and clean telemetry flush).

### Out of Scope
- Running the HTTP LLM Gateway server itself (owned by `W1-S1`).
- Authoring GitHub Actions YAML workflows or Dockerfiles (owned by `W1-S3` and `W2-S1`).
- Executing arbitrary shell commands suggested by untrusted issues, diffs, or specs (strictly forbidden across all subcommands).

---

## 3. User Flows

### Flow 1 — Container Runs `ecc-ci static-gates` Against Read-Only Mount
1. **Entry Point:** CI executes `ecc-ci static-gates --repo /workspace` inside a `--network=none --read-only` container.
2. **Action:** CLI walks `/workspace/.github/workflows/*.{yml,yaml}` and text files within bounded size limits (`<= 2 MB`/file), runs `validateWorkflowSecurity` and `scanUnicodeSafety`.
3. **Outcome:** Writes structured report (JSON if `--json`, concise `file:line:rule` summary otherwise) and exits `0` (clean) or `1` (violations found).

### Flow 2 — Consumer Repository Adopts Pipeline via `ecc-ci init`
1. **Entry Point:** Maintainer runs `ecc-ci init --target . --preset review-only --ref <40-char-sha> --gateway-url https://gateway.example.com --image ghcr.io/org/ecc-ci-runner@sha256:...`.
2. **Action:** CLI validates target directory, validates 40-char `--ref` and `@sha256:` image format, and writes thin caller `.github/workflows/ecc-review.yml` + `.ecc/config.json` (or prints planned file list under `--dry-run`).
3. **Outcome:** Generated workflows pass `ecc-ci static-gates` with `0` violations immediately.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **`ecc-ci` CLI Entrypoint** | Prints usage help and exits `0` on `--help` / `--version` | Parses strict argv flags via Node `util.parseArgs` (rejects unknown flags) | Prints sanitized single-line error JSON to `stderr` and exits `1` (validation/runtime) or `2` (usage/context-gate) | Zero args prints usage to `stderr` and exits `2` | Executes subcommand, writes declared `--out*` files atomically (`0o600`), exits `0` |
| **LLM-Backed Subcommands (`plan`, `tdd-*`, `build-fix`, `review-dimension`, `verify-findings`, `memory-compact`)** | Requires `LLM_GATEWAY_URL` + `LLM_GATEWAY_OIDC_TOKEN` | Sends typed `GatewayRequestV1` with timeout (`<= 120s`) and budget header | Writes fail-closed telemetry/artifact (`ok: false` / `incomplete: true` for review) and exits `1`; never prints token values | Empty diff in `memory-compact` or zero findings in `verify-findings` produces clean no-op / `CLEAN` verdict | Writes validated output JSON + `telemetry.json` and exits `0` |
| **`ecc-ci init`** | Dry-run safe; refuses overwrite without `--force` | Validates target path, `--ref`, `--image`, and renders templates | Exits `1` on invalid 40-char SHA, invalid `@sha256:` digest, path traversal, or existing conflicting file | `--preset minimal` scaffolds static-gates workflow only | Writes valid SHA-pinned consumer files and prints created path list |

---

## 5. Business Logic

1. **Strict Tool-Authority, Entrypoint Normalization & Read-Only Enforcement:**
   - `IF` `ecc-ci` receives an optional leading `"ecc-ci"` positional token (e.g., container invocation `docker run ... <image> ecc-ci <subcommand>`) `-> THEN` shift that leading token transparently before subcommand dispatch so both `<image> <subcommand>` and `<image> ecc-ci <subcommand>` execute identically.
   - `IF` subcommand is in `["static-gates", "review-dimension", "verify-findings"]` `-> THEN` `ECC_ALLOWED_TOOLS` MUST equal `"NONE"` (or unset) and the command MUST NEVER write inside `--repo`; writes are strictly confined to declared `--out*` paths.
   - `IF` subcommand is `"plan"` `-> THEN` repository mount is strictly read-only (`Read`/`Grep`/`Glob` file inspection bounded to `<= 200` files, `<= 64 KB`/file, zero symlinks); writes are strictly confined to `--out-plan` and `--out-telemetry`.
2. **Write-Plane Containment (`tdd-red`, `tdd-green`, `build-fix`):**
   - `IF` gateway returns proposed file edits `-> THEN` validate EVERY target path through `assertPathWithinRoot(repoDir, relPath)` AND `checkConfigProtection([relPath], diffText)` **before** writing a single byte to disk.
   - `IF` subcommand is `"tdd-red"` AND any proposed path does not match test-file patterns (`/(^|\/)(test|tests|__tests__)\/|(\.test\.|\.spec\.|_test\.)/`) `-> THEN` reject batch and exit `1` (`RED_NON_TEST_WRITE`).
   - `IF` any proposed file write creates a symlink or introduces skipped tests `-> THEN` abort atomically without modifying repository files and exit `1`.
3. **Fail-Closed Review & Skeptic Synthesis (`review-dimension`, `verify-findings`):**
   - `IF` `review-dimension` encounters gateway HTTP error, timeout, or `FINDINGS_SCHEMA` failure `-> THEN` write `{ dimension, agent, ok: false, error, findings: [], costUsd: 0 }` to `--out` and exit `1`.
   - `IF` `verify-findings` detects any missing or `ok: false` expected dimension in `--barrier-dir` `-> THEN` emit `verdict: "CHANGES_REQUESTED"` and `incomplete: true` without invoking unnecessary skeptic calls for missing artifacts.
4. **Memory Compaction Guard (`memory-compact`):**
   - `IF` `--diff` is empty or yields zero durable lessons `-> THEN` write zero files in `--memory-dir` and exit `0`.
   - `IF` a proposed memory entry violates `MemoryEntryV1` (`^mem_[a-z0-9][a-z0-9_-]{2,127}$`, `trust: "unreviewed"`, zero BiDi, zero secrets) `-> THEN` reject write and exit `1`.
5. **Gateway Client Security (`gateway-client.ts`):**
   - `IF` `LLM_GATEWAY_URL` uses `http://` AND hostname is NOT in `["127.0.0.1", "localhost", "::1"]` `-> THEN` refuse outbound call (`INSECURE_GATEWAY_URL`) so OIDC tokens never traverse plaintext networks.
   - Pass OIDC token strictly in `Authorization: Bearer <token>` header (never query params, never logged).

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | `ECC_ASSETS_DIR` is unset or points to an empty directory | Asset loader logs one `info` event and uses built-in `@ecc-github-agents/core` prompt templates and stack rules cleanly without crashing. |
| `EC-02` | Gateway returns `402 Budget Exceeded` mid-TDD loop | CLI halts loop immediately, writes partial `telemetry.json` with `budgetExceeded: true`, and exits `1` (fail closed). |
| `EC-03` | `verify-findings` receives malformed JSON in one `findings.json` artifact | Marks that dimension failed (`incomplete: true`), sets `verdict: "CHANGES_REQUESTED"`, writes `verdict.json`, and exits `0` (so downstream workflow step publishes fail-closed Check Run). |
| `EC-04` | `ecc-ci init` invoked with mutable tag `--ref main`, all-zeros placeholder `--ref 0000...`, or unpinned `--image org/img:latest` | Rejects immediately with exit `2` requiring a non-zero 40-char hex `--ref` and `@sha256:<64-hex>` `--image`. |
| `EC-05` | Context usage reaches `90%` vs `96%` under `ECC_CONTEXT_GATE_MODE=enforce` | At `>= 90%` trims low-priority context and emits warning telemetry; at `>= 96%` halts with exit `2` and flushes checkpoint telemetry. |
| `EC-06` | `tdd-green` receives model edit containing `../outside.ts` | `assertPathWithinRoot` rejects the entire edit batch before touching the filesystem and exits `1`. |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `LLM_GATEWAY_URL` | `https://...` (or loopback `http://`) | Unset | Fails LLM subcommands (`MISSING_GATEWAY_URL`); unused by `static-gates`/`init` | `Yes` (LLM cmds) |
| `LLM_GATEWAY_OIDC_TOKEN` | Non-empty bearer token | Unset | Fails LLM subcommands (`MISSING_AUTH_TOKEN`); unused by `static-gates`/`init` | `Yes` (LLM cmds) |
| `ECC_ASSETS_DIR` | Directory path | Unset (built-in fallback) | Treated as unset (built-in fallback) | `No` |
| `ECC_MODEL_TIER` | `fast \| standard \| reasoning` (aliases: `haiku`, `sonnet`, `opus`) | Subcommand default | Fails validation (`INVALID_TIER`) | `No` |
| `ECC_MAX_BUDGET_USD` | Finite float `> 0` | `2.50` | Fails validation (`INVALID_BUDGET`) | `No` |
| `ECC_MAX_TURNS` | Integer `1..100` | `25` | Fails validation (`INVALID_MAX_TURNS`) | `No` |
| `ECC_CONTEXT_GATE_MODE` | `enforce \| warn` | `enforce` | Fails validation (`INVALID_CONTEXT_MODE`) | `No` |
| `ECC_RUN_ID` | Opaque string | `local-<pid>` | Falls back to `local-<pid>` | `No` |
| `ECC_AGENT` | Agent identifier (e.g., `code-reviewer`) | Subcommand default | Fails validation (`INVALID_AGENT`) | `No` |
| `ECC_DIMENSION_KEY` | Review dimension key (overridden by `--dimension`) | Unset | Fails `review-dimension` when `--dimension` also omitted | `Yes` (`review-dimension`) |
| `ECC_DIMENSION_LABEL` | Human-readable review label | Defaults to `ECC_DIMENSION_KEY` | Falls back to `ECC_DIMENSION_KEY` | `No` |
| `ECC_ALLOWED_TOOLS` | `NONE` or comma-separated tool names | Subcommand policy | Treated as unset (subcommand policy) | `No` |
| `ECC_COMMIT_SHA` | 40-char lowercase hex (overridden by `--commit-sha`) | Unset | Fails `memory-compact` when `--commit-sha` also omitted | `Yes` (`memory-compact`) |
| `ECC_REFUTE_MIN_CONFIDENCE` | Finite float `0.5..1.0` | `0.8` | Fails validation (`INVALID_CONFIDENCE`) | `No` |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// Programmatic ESM SDK Exports (packages/cli/src/index.ts)
export {
  runStaticGates,
  runPlan,
  runTddRed,
  runTddGreen,
  runBuildFix,
  runReviewDimension,
  runVerifyFindings,
  runMemoryCompact,
  runInit,
  GatewayClient,
  EccAssetLoader,
};

// Output Files (all atomic write tmp + rename, mode 0o600):
// plan_output.json: { markdown, blastRadiusTier, classification, completenessScore, recommendedAgents }
// red_manifest.json: { testFiles: string[], planTasks: Array<{ task: string, testFile: string }> }
// findings.json: { dimension, agent, ok, error?, findings: FindingV1[], costUsd }
// verdict.json: VerdictV1
// telemetry*.json: { runId, totalCostUsd, totalTokens, routedSkills, modelsUsed, budgetExceeded }
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **Static-Gates / Review Caller** | `--repo` read-only tree | Local filesystem read only; zero writes to `--repo`, zero network for `static-gates` | Exits `1` on violations; never modifies `--repo` |
| **LLM Subcommand Caller** | `LLM_GATEWAY_URL/v1/complete` | `Authorization: Bearer ${LLM_GATEWAY_OIDC_TOKEN}` over HTTPS (or loopback HTTP only) | Exits `1` on non-loopback HTTP, missing token, or `401`/`402`/`403` |
| **Consumer Repo Maintainer (`init`)** | `--target` consumer directory | Explicit local filesystem path verified via `assertPathWithinRoot`; refuses overwrite unless `--force` | Exits `1` on conflict or traversal; exits `2` on unpinned SHA/digest |

---

## 9. Acceptance Criteria

1. **`AC-W1B-01` (All 9 Subcommands Wired & CLI-Runnable):** Running compiled `node packages/cli/dist/bin/ecc-ci.js --help` lists all `9` subcommands (`static-gates`, `plan`, `tdd-red`, `tdd-green`, `build-fix`, `review-dimension`, `verify-findings`, `memory-compact`, `init`) and unknown flags exit `2`.
2. **`AC-W1B-02` (Security Verification — Transport, Containment & Fail-Closed):** Unit tests prove: (a) non-loopback `http://example.com` is rejected with `INSECURE_GATEWAY_URL`, (b) `tdd-red` rejects non-test writes (`src/app.ts`) and path traversals (`../x`), (c) `tdd-green`/`build-fix` block edits to `.eslintrc.json`, `.github/workflows/ci.yml`, and `it.skip(`, (d) `review-dimension` emits `{ ok: false }` on gateway error, (e) `verify-findings` emits `incomplete: true` + `CHANGES_REQUESTED` on missing artifact, (f) `memory-compact` rejects missing `trust: unreviewed` or secret tokens.
3. **`AC-W1B-03` (`ecc-ci init` Self-Validating Scaffold):** Running `ecc-ci init` into a temp directory (`--preset review-only` and `--preset full`) produces workflow files that pass `ecc-ci static-gates --repo <tempdir>` with exit `0` and `0` violations.
4. **`AC-W1B-04` (Build, Lint & Coverage Floor):** `npm --workspace=@ecc-github-agents/cli run build && npm --workspace=@ecc-github-agents/cli test` passes via `c8` with `>= 80%` lines, branches, functions, and statements.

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
  1. *(Security & Fail-Closed)* Initial draft allowed plain `http://` `LLM_GATEWAY_URL` for arbitrary hosts, exposing OIDC JWTs in transit.
  2. *(Contract & Wire Parity)* Initial draft accepted only canonical tier names (`fast`/`standard`/`reasoning`), breaking parity with workflow env vars (`haiku`/`sonnet`/`opus`).
  3. *(Completeness & Ambiguity)* Initial draft did not enforce pinned 40-char `--ref` and `@sha256:` `--image` validation inside `ecc-ci init`.
- **Refinements Applied:** Locked HTTPS-only transport with loopback exception (Section 5), explicitly mapped legacy ECC tier aliases (`haiku`/`sonnet`/`opus` -> `fast`/`standard`/`reasoning`) in Section 7.1, and mandated SHA/digest validation + `static-gates` verification on `ecc-ci init` output (Sections 4, 6, 9).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.5 / 10`
- **Gate Verdict:** **`GO`**
