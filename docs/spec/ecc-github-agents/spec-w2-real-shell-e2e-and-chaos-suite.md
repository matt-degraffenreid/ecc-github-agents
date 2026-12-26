# SDD Specification — Wave 2: Real-Shell E2E & Adversarial Chaos Verification Suite (`W2-S2`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (exercises compiled `packages/core`, `packages/gateway`, `packages/cli`, `actions/*`, and `templates/*` from Waves `0`–`1`; net-new files in Lane `2B`: `tests/e2e/helpers/harness.mjs` [new], `tests/e2e/pipeline-happy-path.test.mjs` [new], `tests/e2e/anti-green-fake-and-chaos.test.mjs` [new], `tests/e2e/oidc-and-budget-breakers.test.mjs` [new], `tests/e2e/init-consumer-adoption.test.mjs` [new])
- **Placement:** Wave `2` — Spec `W2-S2` of `2` (Concurrent Lane `2B` — parallel with `W2-S1`)
- **Upstream Dependencies:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md), [spec-w1-oidc-llm-gateway.md](./spec-w1-oidc-llm-gateway.md), [spec-w1-ecc-ci-runtime-and-sdk.md](./spec-w1-ecc-ci-runtime-and-sdk.md), [spec-w1-reusable-workflows-actions-and-templates.md](./spec-w1-reusable-workflows-actions-and-templates.md)
- **Downstream Dependents:** [spec-w3-ci-release-docs-and-oss-convergence.md](./spec-w3-ci-release-docs-and-oss-convergence.md)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `ecc-github-agents` currently lacks an end-to-end real-shell integration and adversarial chaos test suite (`tests/e2e/` [new]).
- Unit tests mocking internal functions in isolation can stay green while compiled CLI binaries, real HTTP sockets, git subprocesses, JSONL file locks, and sibling wire contracts fail at runtime ("Green Fakes, Broken Shell").

### Why It Is a Problem
- Without executing the **actual compiled** `packages/cli/dist/bin/ecc-ci.js` (created in Wave `1`) subprocess against a **real running** `packages/gateway/dist/index.js` (created in Wave `1`) HTTP server on `127.0.0.1` over temporary git repositories, wire mismatches, exit-code bugs, and fail-open security regressions escape into production.

### Who Is Affected
- **Repository Maintainers & Release Sign-Off:** Need concrete, reproducible proof that every security invariant, circuit breaker, and consumer import path holds end-to-end before OSS release.
- **External Adopters:** Rely on verified guarantees that anti-green-fake, config-protection, OIDC enforcement, and `ecc-ci init` work in real shells.

---

## 2. Scope

### In Scope
- Implement reusable real-shell E2E harness (`tests/e2e/helpers/harness.mjs` [new]) that:
  - Spawns compiled `packages/gateway/dist/index.js` as a real child process bound strictly to `127.0.0.1:0` (ephemeral loopback port) with isolated temp ledger directory and clean `SIGTERM` teardown in `after()`.
  - Creates ephemeral local Git repositories (`git init -b main` with `-c core.hooksPath=/dev/null`) in `os.tmpdir()` and deletes all temp dirs in `finally`/`after`.
  - Runs compiled `node packages/cli/dist/bin/ecc-ci.js ...` strictly via argv-array `execFileSync`/`spawnSync` (zero shell string interpolation).
- Implement **4 Focused E2E & Chaos Test Modules** (`node --test tests/e2e/*.test.mjs`):
  1. `tests/e2e/pipeline-happy-path.test.mjs` [new]: End-to-end `plan` (`planSha256` verification) -> `tdd-red` (verified non-zero test exit) -> `tdd-green` (passing test exit) -> `review-dimension` + `verify-findings` (dedup + `CLEAN` verdict) -> `memory-compact` (`ecc.memory.v1`, `trust: "unreviewed"`).
  2. `tests/e2e/anti-green-fake-and-chaos.test.mjs` [new]: Adversarial chaos suite proving fail-closed behavior when:
     - RED test passes immediately (Anti-Green-Fake trips).
     - Agent attempts to edit `.eslintrc.json`, `.github/workflows/ci.yml`, or inject `it.skip(` (host config-protection guard blocks).
     - Agent attempts path traversal `../escape.ts` or symlink creation inside `.ecc/memory/team/` (blocked).
     - One review dimension returns `ok: false` or its artifact is missing (skeptic emits `incomplete: true` + `CHANGES_REQUESTED`).
     - Skeptic refutes a `HIGH` finding with `confidence: 0.79` (stays blocking) vs `0.80` (refuted).
     - Memory compaction emits BiDi `\u202E` or synthetic secret token (rejected before commit).
  3. `tests/e2e/oidc-and-budget-breakers.test.mjs` [new]: Spins up a local loopback JWKS server (`127.0.0.1:0`) + ephemeral RSA-2048 keypair (`crypto.generateKeyPairSync`), runs real gateway in `GATEWAY_AUTH_MODE=oidc`, and proves:
     - Valid `RS256` JWT for allowlisted repo succeeds (`200`) and writes `0o600` JSONL ledger row.
     - `alg: none` token and expired token fail (`401`); unlisted repo fails (`403`).
     - Per-run USD cap returns `402` and causes `ecc-ci` to halt with partial telemetry.
     - Repeated identical CI failure digest triggers identical `errorHash` stall detection.
     - Outbound prompt containing synthetic credential is redacted before reaching mock upstream and never appears in gateway stdout/stderr logs.
  4. `tests/e2e/init-consumer-adoption.test.mjs` [new]: Runs compiled `ecc-ci init` into a clean temp consumer git repository across presets (`minimal`, `review-only`, `full`), then executes compiled `ecc-ci static-gates --repo <consumer>` and verifies exit `0` (`0` violations) plus idempotent conflict rejection without `--force`.

### Out of Scope
- Calling live external third-party LLM APIs (Anthropic, OpenAI, Vertex AI, Bedrock) or real GitHub.com remote APIs during automated E2E runs.
- Docker daemon container tests (owned by `W2-S1` `docker/smoke-test.sh`).

---

## 3. User Flows

### Flow 1 — Developer or CI Runs Full Real-Shell E2E Suite
1. **Entry Point:** Operator runs `node --test tests/e2e/*.test.mjs` after building `core`, `gateway`, and `cli`.
2. **Action:** Harness boots real loopback gateway processes (`dev-loopback` and local-JWKS `oidc`), spawns compiled `ecc-ci` binaries against real temporary git repos, and injects all chaos payloads.
3. **Outcome:** All tests complete deterministically in `<= 45s` with `0` failures, `0` skipped tests, and `0` leftover temp directories or child processes.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **`node --test tests/e2e/*.test.mjs`** | Runs compiled `dist/` binaries only (zero TypeScript transpile shims) | Spawning loopback gateway processes and executing sequential/parallel test cases | Exits `1` printing failing assertion, subprocess exit code, and sanitized stderr; still tears down child processes and temp dirs | Zero `.test.mjs` files is impossible once suite lands (explicit file assertions) | Exits `0` with `0` failed and `0` skipped tests |
| **Loopback Test Gateway & JWKS Server** | Ephemeral port on `127.0.0.1:0` (never `0.0.0.0`) | Polling `/healthz` until `200` (`<= 5s` deadline) | Fails test immediately if child process exits prematurely or `/healthz` times out | Clean temp ledger initialized per test suite | Shuts down cleanly via `SIGTERM` (`exit 0`) in `after()` |

---

## 5. Business Logic

1. **Zero-Mock-Wire & Real-Shell Rule:**
   - Every E2E test MUST execute compiled `packages/cli/dist/bin/ecc-ci.js` and compiled `packages/gateway/dist/index.js` as real OS processes communicating over `127.0.0.1` TCP sockets and real filesystem paths.
   - `IF` `packages/cli/dist/bin/ecc-ci.js` or `packages/gateway/dist/index.js` does not exist when tests start `-> THEN` harness fails immediately with `BUILD_REQUIRED` rather than silently falling back to mocks.
2. **Loopback, CI-Parity & Synthetic-Secret Hygiene:**
   - All test HTTP servers (gateway and local OIDC JWKS server) MUST bind strictly to `127.0.0.1`.
   - Happy-path and chaos E2E tests MUST authenticate via the ephemeral local `127.0.0.1` JWKS `oidc` server by default so the entire suite passes identically both locally and inside GitHub Actions (`GITHUB_ACTIONS=true`), where `dev-loopback` is hard-blocked by `W1-S1`.
   - Synthetic tokens used to test secret redaction MUST be assembled dynamically at runtime (e.g., `["ghp", "_", "A".repeat(36)].join("")`) so static OSS sanitizers never mistake test files for leaked real credentials.
3. **Zero Skipped Tests & Strict Teardown:**
   - E2E files MUST contain zero `test.skip`, `it.skip`, or conditional skips.
   - Every spawned child process and `fs.mkdtempSync` workspace MUST be registered in a cleanup hook that terminates children (`SIGTERM` -> `SIGKILL` after 2s) and removes temp directories even when assertions fail.

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | Port conflict on fixed port `8787` during concurrent CI runs | Harness binds strictly to ephemeral `GATEWAY_PORT=0` and parses actual bound `port` from gateway startup JSON event (`event: "gateway_listening"`). |
| `EC-02` | Child process hangs past timeout | Harness enforces `15000ms` per-CLI invocation timeout via `spawnSync(..., { timeout: 15000 })` and fails cleanly with diagnostic stderr. |
| `EC-03` | Test fails midway through git repo mutations | `after()` removes `mkdtempSync` directory unconditionally, ensuring host repo working tree stays untouched (`git status --porcelain` clean). |
| `EC-04` | `dev-loopback` startup attempted with `GITHUB_ACTIONS=true` injected into child env | Child gateway exits `1` immediately (`UNSAFE_DEV_LOOPBACK`) and test verifies port never binds. |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract (E2E Harness)
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `ECC_E2E_TIMEOUT_MS` | Integer `5000..120000` | `15000` | Falls back to `15000` | `No` |
| `ECC_MOCK_SCENARIO` | Scenario JSON file path for gateway `mock` provider | Default happy-path mock | Treated as default mock | `No` |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// Gateway startup readiness JSON event parsed by E2E harness:
{ "level": "info", "event": "gateway_listening", "host": "127.0.0.1", "port": 54321, "authMode": "oidc", "provider": "mock" }

// Mock Scenario Fixture Contract (passed to mock provider in E2E):
{
  "responses": Array<{ "matchAgent"?: string, "status"?: number, "content": string, "inputTokens": number, "outputTokens": number, "costUsd": number }>
}
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **E2E Test Runner** | Temp directories in `os.tmpdir()` + `127.0.0.1:0` sockets | Local unprivileged user; zero writes to repo working tree, zero external network egress | Fails test if any write escapes temp dir or binds non-loopback address |
| **OIDC E2E Test Client** | Loopback `oidc`-mode gateway | Ephemeral RSA-2048 signed JWT verified against local `127.0.0.1` JWKS endpoint | Rejects forged `alg: none` (`401`), expired (`401`), and unlisted repo (`403`) |

---

## 9. Acceptance Criteria

1. **`AC-W2B-01` (Happy-Path Compiled CLI <-> Gateway Flow):** `node --test tests/e2e/pipeline-happy-path.test.mjs` proves `plan` -> `tdd-red` (`RED != 0`) -> `tdd-green` (`GREEN == 0`) -> `review-dimension` -> `verify-findings` -> `memory-compact` all succeed via compiled binaries and loopback HTTP.
2. **`AC-W2B-02` (Security Verification — Chaos & Anti-Green-Fake Suite):** `node --test tests/e2e/anti-green-fake-and-chaos.test.mjs` proves all `6` chaos scenarios fail closed (passing RED test rejected, `.eslintrc.json`/workflow/`it.skip` blocked, traversal/symlink blocked, missing dimension forces `incomplete: true`, `0.79` skeptic confidence stays blocking, BiDi/secret memory rejected).
3. **`AC-W2B-03` (Security Verification — Live Local OIDC, Budget Cap & Zero-Secret Logs):** `node --test tests/e2e/oidc-and-budget-breakers.test.mjs` proves real `RS256` JWKS verification, `401`/`403`/`402` enforcement, `dev-loopback` refusal under `GITHUB_ACTIONS=true`, `0o600` JSONL ledger permissions, and zero leaked tokens in gateway stdout/stderr.
4. **`AC-W2B-04` (Consumer Adoption Proof & Clean Exit):** `node --test tests/e2e/init-consumer-adoption.test.mjs` proves `ecc-ci init` output passes `ecc-ci static-gates` across all presets, `bash scripts/sanitize-check.sh` exits `0` on `tests/e2e/**`, and zero orphaned temp dirs/processes remain after `node --test tests/e2e/*.test.mjs`.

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
  1. *(Security & Fail-Closed)* Initial draft tested only `dev-loopback` mode in E2E, leaving real `RS256` OIDC JWKS verification untested over HTTP sockets.
  2. *(Toolchain & Hygiene)* Initial draft used fixed port `8787` and literal fake GitHub token strings that would trigger `scripts/sanitize-check.sh`.
  3. *(Lifecycle & Resources)* Initial draft did not enforce `SIGTERM` cleanup or fail fast when `dist/` binaries were unbuilt.
- **Refinements Applied:** Added local `127.0.0.1:0` JWKS server + ephemeral RSA-2048 `oidc` E2E module (`oidc-and-budget-breakers.test.mjs`) (Sections 2, 9), switched to ephemeral `GATEWAY_PORT=0` + runtime-assembled synthetic tokens (Sections 5, 6), and required `BUILD_REQUIRED` pre-check + guaranteed child teardown (Sections 5, 6).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.6 / 10`
- **Gate Verdict:** **`GO`**
