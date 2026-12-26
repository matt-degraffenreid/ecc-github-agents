# SDD Specification — Wave 1: Reusable Workflows, Composite Actions & Caller Templates (`W1-S3`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (consumes `@ecc-github-agents/core` validator created in Wave `0`; net-new files in Lane `1C`: `.github/workflows/reusable-agent-plan.yml` [new], `.github/workflows/reusable-agent-tdd.yml` [new], `.github/workflows/reusable-agent-review.yml` [new], `.github/workflows/reusable-agent-memory.yml` [new], `actions/static-gates/action.yml` [new], `actions/config-protection-guard/action.yml` [new], `actions/red-proof-gate/action.yml` [new], `templates/workflows/agent-plan.yml` [new], `templates/workflows/agent-tdd-implement.yml` [new], `templates/workflows/agent-review-pr.yml` [new], `templates/workflows/agent-memory-compact.yml` [new], `tests/workflows/workflows.test.mjs` [new])
- **Placement:** Wave `1` — Spec `W1-S3` of `3` (Concurrent Lane `1C` — parallel with `W1-S1`, `W1-S2`)
- **Upstream Dependencies:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md)
- **Downstream Dependents:** [spec-w2-real-shell-e2e-and-chaos-suite.md](./spec-w2-real-shell-e2e-and-chaos-suite.md), [spec-w3-ci-release-docs-and-oss-convergence.md](./spec-w3-ci-release-docs-and-oss-convergence.md)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `ecc-github-agents` currently contains zero reusable GitHub Actions workflows, zero standalone Composite Actions, and zero consumer caller templates (`.github/workflows/reusable-agent-plan.yml` [new], `actions/static-gates/action.yml` [new], `templates/workflows/agent-review-pr.yml` [new]).
- Copy-pasting 1,500+ lines of raw workflow YAML into every downstream repository creates unmaintainable drift and increases the chance of weakening security controls (`persist-credentials`, `harden-runner`, `.git:ro`, SHA pins).

### Why It Is a Problem
- Downstream repositories need two clean adoption paths: (a) drop-in standalone deterministic Composite Actions (`static-gates`, `config-protection-guard`, `red-proof-gate`) requiring zero LLM Gateway, and (b) 25-line caller workflows invoking SHA-pinned `workflow_call` reusable workflows for the full autonomous SDLC pipeline.
- Every single workflow and action MUST pass ECC's 10-rule workflow security validator with `0` violations.

### Who Is Affected
- **External Repository Maintainers:** Import `reusable-agent-*.yml` or `actions/*` via pinned 40-char SHAs without maintaining thousands of lines of YAML.
- **Security Reviewers:** Audit one authoritative set of pinned reusable workflows and composite actions.

---

## 2. Scope

### In Scope
- Implement **4 Reusable `workflow_call` Workflows** under `.github/workflows/` [new] preserving 100% security and state-machine parity with the Three-Plane Isolation architecture:
  1. `.github/workflows/reusable-agent-plan.yml`: `gate-and-authorize` -> `approve-plan-gate` (Gate 1 App token `issues:write` only) / `plan-and-triage` (`:ro` workspace, `planSha256`, secret redaction, bot-authenticated state block).
  2. `.github/workflows/reusable-agent-tdd.yml`: `resolve-and-authorize` (same-repo `^agent/issue-\d+$`, stall `errorHash`, retry `<= 3`, `$12.00` cap) -> `tdd-implement` (atomic non-force branch claim, fresh OIDC tokens per RED/GREEN, `.git:ro`, RED proof gate, host config-protection + anti-skip guard, `>= 80%` coverage) / `self-heal-ci` / `escalate-to-human` (Gate 4).
  3. `.github/workflows/reusable-agent-review.yml`: `preflight-and-static-gates` (AgentShield SARIF + immutable `--network=none :ro` `ecc-ci static-gates` + bounded hunk-indexed diff + dynamic matrix) -> `parallel-review` (`NONE` tools, default branch rules `:ro`) -> `dedup-verify-and-gate` (fail-closed `action_required` Check Run; never submits `APPROVE`).
  4. `.github/workflows/reusable-agent-memory.yml`: Trusted default-branch post-merge compaction -> `.ecc/memory/team/mem_*.md` validation (`trust: unreviewed`, zero symlinks/BiDi/secrets) -> non-force `ecc-memory/<sha>` PR (Gate 3).
- Implement **3 Standalone Composite Actions** under `actions/` [new] (each runnable independently by external repos):
  1. `actions/static-gates/action.yml`: Runs pinned OCI `ecc-ci static-gates --repo /workspace` (`--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true`) or local Node `@ecc-github-agents/cli`.
  2. `actions/config-protection-guard/action.yml`: Host-side Node guard verifying committed, staged, unstaged, and untracked files against protected directories, ECC `config-protection.js` basenames at any depth, symlinks, and skipped tests.
  3. `actions/red-proof-gate/action.yml`: Host-side Node guard verifying `red_manifest.json` safe paths, test-only git status isolation, and argv-safe non-zero test exit (`RED != 0`).
- Implement **4 Thin Caller Templates** (`<= 45` lines each) under `templates/workflows/` [new] invoking the reusable workflows via `uses: <owner>/ecc-github-agents/.github/workflows/reusable-agent-*.yml@0000000000000000000000000000000000000000 # replace with pinned release commit SHA` (so `WF08` structural validation passes while `ecc-ci init` replaces the placeholder with the consumer's real `--ref <40-char-sha>`).
- Implement `tests/workflows/workflows.test.mjs` [new] verifying: (a) YAML parse via `js-yaml` `JSON_SCHEMA`, (b) `validateWorkflowSecurity()` returning `0` violations across all reusable workflows and caller templates, (c) `node --check` on every `actions/github-script` JS block and embedded Node heredoc, (d) `bash -n` on every shell `run:` step, and (e) exact 40-char SHA pinning against the verified Action SHA table in `master-plan.md`.

### Out of Scope
- Self-hosting repository CI and release workflows (`.github/workflows/ci.yml`, `.github/workflows/release.yml` — owned serially by `W3-S1`).
- Container image builds and live E2E execution (owned by `W2-S1` and `W2-S2`).

---

## 3. User Flows

### Flow 1 — External Repo Adopts Standalone Composite Actions Only
1. **Entry Point:** Consumer adds `uses: <owner>/ecc-github-agents/actions/static-gates@<40-char-sha>` and `config-protection-guard@<40-char-sha>` to its existing CI workflow.
2. **Action:** Actions execute deterministically on the runner with zero LLM Gateway, zero GitHub App, and zero external secrets.
3. **Outcome:** Blocks insecure workflow edits, BiDi injections, linter weakening, symlinks, and skipped tests.

### Flow 2 — External Repo Adopts Full Autonomous SDLC via Thin Caller Templates
1. **Entry Point:** Consumer installs `templates/workflows/agent-{plan,tdd-implement,review-pr,memory-compact}.yml` (or runs `ecc-ci init`), passing `ecc_image`, `llm_gateway_url`, `llm_gateway_host`, and secrets (`ECC_APP_PRIVATE_KEY` where required).
2. **Action:** GitHub events trigger thin callers which pass event context into `workflow_call` reusable workflows with strict least-privilege job permissions.
3. **Outcome:** Enforces Three-Plane Isolation and all 4 Human Gates end-to-end.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **Reusable Workflows (`workflow_call`)** | Top-level `permissions: {}`; inactive until caller triggers matching event | Executing job DAG (`harden-runner` egress block active) | Fails closed (`core.setFailed`, `action_required` Check Run, or Gate 4 `agent:needs-human`) | Non-matching trigger or unauthorized actor sets `should_run=false` and skips downstream jobs cleanly | Posts verified RFC/PR/Check Run/Memory PR and uploads signed telemetry artifact |
| **Composite Actions (`actions/*`)** | Invoked per step with validated inputs | Running read-only container or host Node guard | Non-zero exit code with exact violated file path and rule ID (never leaks secrets) | Zero changed files in `config-protection-guard` exits `0` cleanly | Exits `0` with concise audit summary in GitHub Step Summary |
| **Caller Templates (`templates/workflows/*`)** | Pinned to 40-char SHA placeholder with clear `vars.*` / `secrets.*` inputs | Delegating to `reusable-agent-*.yml` | Rejected at preflight if consumer omits required `ecc_image` digest or `llm_gateway_url` | Fork PR triggers Plane 1 static gates only (`trusted_llm_eligible=false`) | Passes `validateWorkflowSecurity` with `0` violations |

---

## 5. Business Logic

1. **Mandatory Security Compliance Across All 4 Reusable Workflows & 4 Templates:**
   - Every workflow MUST declare top-level `permissions: {}` and zero top-level `id-token: write`.
   - Every `actions/checkout` MUST declare `persist-credentials: false`.
   - Every third-party `uses:` reference MUST pin to the exact verified 40-char commit SHA listed in `master-plan.md` Section 1.1.
   - Zero `pull_request_target` triggers, zero `actions/cache` steps, zero `workflow_run` head checkouts, and zero untrusted `${{ github.event.* }}` interpolations inside `run:` blocks.
   - Every `npm ci` MUST pass `--ignore-scripts`.
2. **Input Parameterization (`workflow_call`):**
   - `IF` caller passes `ecc_image` not matching `/^[a-z0-9./_-]+@sha256:[a-f0-9]{64}$/` `-> THEN` preflight step fails closed immediately (`UNPINNED_ECC_IMAGE`).
   - `IF` caller passes `llm_gateway_host` containing whitespace, newline, or shell metacharacters `-> THEN` preflight rejects before passing to `harden-runner` or `docker run`.
3. **Git Credential & Container Isolation:**
   - Every container `docker run` MUST pass `<subcommand>` directly to the image `ENTRYPOINT` (`docker run ... "${ECC_IMAGE}" <subcommand> ...`) matching `W2-S1` `Dockerfile.ecc-ci`.
   - Every write-plane `docker run` MUST mount `${GITHUB_WORKSPACE}/.git:/workspace/.git:ro` with `-e GIT_OPTIONAL_LOCKS=0`, `--user "$(id -u):$(id -g)"`, `--cap-drop=ALL`, and `--security-opt=no-new-privileges:true`.
   - Every host `git` command MUST pass `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, mask base64 App tokens via `::add-mask::`, and inject auth exclusively via `GIT_CONFIG_COUNT=1` env vars (never CLI args).
   - Every `git push` MUST be non-force (`push origin "HEAD:refs/heads/${BRANCH}"`).
4. **Gate 2 & Fork Isolation Invariants:**
   - `reusable-agent-review.yml` MUST NEVER submit GitHub review event `"APPROVE"` (only `"REQUEST_CHANGES"` or `"COMMENT"`).
   - `IF` PR head repo differs from base repo (fork PR) `-> THEN` `trusted_llm_eligible` MUST equal `"false"` so Plane 2/3 OIDC jobs never run on fork code while Plane 1 static gates still run.

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | Inline PR review comment targets an off-hunk line (GitHub HTTP `422`) | Hunk RIGHT-line index routes off-hunk findings into the PR summary body AND `createReview` wraps inline submission in `try/catch` falling back to summary-only review + fail-closed Check Run. |
| `EC-02` | `parallel-review` matrix job crashes or times out before uploading `findings.json` | Barrier job (`if: always()`) verifies every `expectedDimensions` artifact exists and has `ok !== false`; missing artifact forces `incomplete: true` + `action_required` Check Run + job failure. |
| `EC-03` | `agent-memory-compact.yml` runs on a merge commit with diff `> 60 KB` under `set -euo pipefail` | Writes `git show` to temp file before `head -c 60000` (avoiding `SIGPIPE` exit `141`), then deletes temp file. |
| `EC-04` | Bot-loop trigger (`ecc-automation[bot]` pushes `chore(memory):` or comments on issue) | `if:` conditions plus Job 1 JS actor checks (`actor.endsWith('[bot]') || sender.type === 'Bot'`) suppress loops unconditionally except verified Gate 1 App label transitions. |
| `EC-05` | Composite Action `red-proof-gate` receives `testFiles` containing `; rm -rf /` or `../x` | `safePathRe` (`^[A-Za-z0-9][A-Za-z0-9_./-]*$`) + `..` + `path.isAbsolute` check rejects before `spawnSync('npm', ['test', '--', ...testFiles])` (argv array, zero shell). |
| `EC-06` | `workflow_call` called with unset optional inputs (`max_heal_attempts`, `min_coverage_pct`) | Explicit typed defaults (`3`, `80`, `0.8`, `120000`, `12.00`) apply deterministically; empty string `""` fails numeric validation in Job 1. |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract (`workflow_call` Inputs & Secrets)
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `ecc_image` (input) | `<registry>/<img@sha256:64-hex>` | None | Fails preflight (`UNPINNED_ECC_IMAGE`) | `Yes` |
| `llm_gateway_url` (input) | `https://<host>` | None | Fails preflight (`MISSING_GATEWAY_URL`) | `Yes` (LLM flows) |
| `llm_gateway_host` (input) | `<host>:443` for `harden-runner` | Derived/explicit | Fails preflight if invalid host:port | `Yes` (LLM flows) |
| `ecc_app_id` (input) | Numeric GitHub App ID | `""` | Skips App token mint on read-only flows; fails write flows | `Yes` (write flows) |
| `ecc_app_slug` (input) | `^[a-z0-9][a-z0-9-]{0,38}$` | `ecc-automation` | Fails validation | `No` |
| `ECC_APP_PRIVATE_KEY` (secret) | GitHub App PEM key | None | Required only by `approve-plan-gate`, `tdd-implement`, `self-heal-ci`, `compact-memory` | `Yes` (write flows) |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// Composite Action Interfaces:
// 1. actions/static-gates/action.yml
//    inputs: repo_path (default "."), ecc_image (optional @sha256), mode ("docker" | "node")
//    outputs: violation_count
// 2. actions/config-protection-guard/action.yml
//    inputs: base_sha (required), repo_path (default ".")
//    outputs: checked_files_count
// 3. actions/red-proof-gate/action.yml
//    inputs: manifest_path (required), test_command (default "npm test --"), issue_number (optional)
//    outputs: test_file_count, red_exit_code
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **External Non-Collaborator** | `/approve-plan`, `/implement`, `/fix-ci`, `/review` ChatOps | Live `repos.getCollaboratorPermissionLevel` requiring `admin`, `maintain`, or `write` | `/approve-plan` fails job; other ChatOps skip with `should_run=false` |
| **Fork PR Contributor** | `reusable-agent-review.yml` | `pr.head.repo.full_name !== repoFullName` -> Plane 1 static gates only (`contents: read`) | `trusted_llm_eligible=false`; zero OIDC tokens minted, zero write tokens minted |
| **GitHub App Installation Token** | Branch push / label / PR creation | Per-job `actions/create-github-app-token` downscoped strictly to required `permission-*` fields | Token expires at job end; never requested in untrusted jobs |

---

## 9. Acceptance Criteria

1. **`AC-W1C-01` (Security Verification — 10-Rule Validator `0` Violations):** `node --test tests/workflows/workflows.test.mjs` runs `@ecc-github-agents/core`'s `validateWorkflowSecurity()` over all `4` `.github/workflows/reusable-agent-*.yml` and all `4` `templates/workflows/*.yml`, asserting `0` violations across rules `WF01`–`WF10`.
2. **`AC-W1C-02` (Embedded JS & Shell Syntax Proof):** `tests/workflows/workflows.test.mjs` extracts every `actions/github-script` JS block and inline Node heredoc and runs `node --check`, extracts every Bash `run:` block and runs `bash -n`, and asserts `0` syntax errors across all `11` YAML files (4 reusable workflows, 3 actions, 4 templates).
3. **`AC-W1C-03` (Action SHA Pinning Parity):** `tests/workflows/workflows.test.mjs` asserts 100% of external `uses:` references match the exact 40-char SHAs in `master-plan.md` Section 1.1 and zero `actions/cache`, zero `pull_request_target`, and zero `"APPROVE"` review events exist.
4. **`AC-W1C-04` (Composite Action Behavioral Verification):** Automated tests exercise `actions/config-protection-guard` and `actions/red-proof-gate` scripts against temporary git repos proving: (a) `.eslintrc.json` and `it.skip(` edits exit non-zero, (b) passing RED test exits non-zero (Anti-Green-Fake tripped), and (c) failing RED test exits `0`.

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

- **Initial Draft Completeness Score:** `7.7 / 10`
- **Findings Identified:**
  1. *(Security & Fail-Closed)* Initial draft did not validate `ecc_image` against `@sha256:<64-hex>` or sanitize `llm_gateway_host` inside `workflow_call` inputs.
  2. *(Contract & Wire Parity)* Initial draft placed reusable workflows and repo `ci.yml`/`release.yml` in the same lane, conflicting with Wave 3 serialization.
  3. *(Toolchain & Hygiene)* Initial draft lacked automated execution tests for the composite action scripts (`config-protection-guard`, `red-proof-gate`).
- **Refinements Applied:** Added strict `workflow_call` input validation rules (Sections 5, 7.1), isolated `ci.yml`/`release.yml` to Wave 3 (`W3-S1`) (Section 2 Out of Scope), and added temp-git behavioral assertions for Composite Actions in `AC-W1C-04` (Section 9).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.6 / 10`
- **Gate Verdict:** **`GO`**
