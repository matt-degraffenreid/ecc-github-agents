# System Architecture

`ecc-github-agents` implements an event-driven GitHub Actions automation pipeline grounded in the `affaan-m/ECC` (`v2.2.3`) harness architecture. Every component enforces strict TypeScript contracts, Three-Plane Isolation, fail-closed verification, and zero raw LLM secrets on CI runners.

---

## 1. Three-Plane Isolation Model

```mermaid
flowchart TB
  subgraph Plane1["Plane 1 — Untrusted Analysis (Zero Secrets)"]
    P1A["Pull Request Head Checkout (persist-credentials: false)"]
    P1B["ecc-ci static-gates (--network=none, --read-only)"]
    P1C["AgentShield SARIF Upload"]
    P1D["Bounded Diff & Stack Context Extractor (<= 120 KB)"]
    P1A --> P1B --> P1C --> P1D
  end

  subgraph Plane2["Plane 2 — Trusted Control Plane (Read-Only Reviewers)"]
    P2A["Default-Branch Checkout Only"]
    P2B["Parallel Dimension Matrix (ECC_ALLOWED_TOOLS=NONE)"]
    P2C["Barrier: ecc-ci verify-findings (file::evidence dedup + reasoning skeptic >= 0.8)"]
    P2D["GitHub Check Run (action_required on blocking/incomplete; NEVER APPROVE)"]
    P2A --> P2B --> P2C --> P2D
  end

  subgraph Plane3["Plane 3 — Trusted Autonomous Write Plane (Same-Repo Only)"]
    P3A["Gate 1: Collaborator RBAC + planSha256 Verification"]
    P3B["Atomic Non-Force Ref Claim (agent/issue-N)"]
    P3C["tdd-red -> host red-proof-gate (RED != 0) -> tdd-green -> host config-protection-guard"]
    P3D["Bounded build-fix (<= 3 attempts, errorHash stall breaker, <= $12.00 cap)"]
    P3E["Post-Merge memory-compact -> ecc-memory/* PR (Gate 3)"]
    P3A --> P3B --> P3C --> P3D --> P3E
  end

  Plane1 -->|"Sanitized context.json Artifact (Same-Repo PRs Only)"| Plane2
```

- **Plane 1 (Untrusted Analysis):** Evaluates untrusted PR diffs with zero secrets and read-only git credentials. Fork PRs execute Plane 1 exclusively (`trusted_llm_eligible=false`) so untrusted forks cannot mint OIDC tokens or invoke the gateway.
- **Plane 2 (Trusted Control Plane):** Checks out the default branch, never executes PR code, forces `ECC_ALLOWED_TOOLS=NONE` across all reviewer dimensions, and feeds all dimension artifacts into a `if: always()` barrier job that runs `ecc-ci verify-findings`. Missing dimensions, failed dimensions, or skeptic errors force `incomplete: true` and `verdict: "CHANGES_REQUESTED"`.
- **Plane 3 (Trusted Write Plane):** Operates strictly on same-repo `agent/issue-<N>` branches. Containers receive `.git` mounted `:ro` with `GIT_OPTIONAL_LOCKS=0`; host git commits/pushes run with `-c core.hooksPath=/dev/null -c core.fsmonitor=false` after host-side `config-protection-guard` and `red-proof-gate` pass.

---

## 2. Four Non-Bypassable Human Gates & Circuit Breakers

| Gate | Trigger / Boundary | Enforcement Mechanism |
|---|---|---|
| **Gate 1 — Plan Sign-Off** | Issue plan -> `agent:implement` | Collaborator permission check (`admin`/`maintain`/`write`) + bot-authored comment verification + SHA-256 hash match (`planSha256`) against canonical `<!-- ecc-spec-start -->`..`<!-- ecc-spec-end -->` body |
| **Gate 2 — PR Merge** | Automated PR -> `main` | Automation opens PRs and Check Runs only; never submits `"APPROVE"` review events; CODEOWNER merge required |
| **Gate 3 — Memory Review** | Merged commit -> `.ecc/memory/team/` | `reusable-agent-memory.yml` creates an `ecc-memory/<short-sha>` PR with schema-validated `trust: "unreviewed"` entries; never pushes directly to `main` |
| **Gate 4 — Break-Glass Escalation** | Runaway loops or spend | Halts immediately and labels `agent:needs-human` when `attempt > max_heal_attempts` (`3`), `computeErrorHash(log) === lastErrorHash` (stall), or `cumulativeCostUsd >= max_pr_cost_usd` (`12.0`) |

---

## 3. Workspace Architecture

### `@ecc-github-agents/core` (`packages/core`)
Pure TypeScript foundation with zero network I/O and two pure-JS runtime dependencies (`zod@^4.6.7`, `js-yaml@^4.3.3`):

- `src/schemas/index.ts`: Single source of truth for all wire, artifact, state, memory, and ledger Zod schemas.
- `src/security/`: `workflow-validator.ts` (10-rule `WF01`–`WF10`), `unicode-safety.ts`, `path-guard.ts`, `config-protection.ts`, `secret-redactor.ts`.
- `src/state/pipeline-state.ts`: Canonical spec hashing, trusted bot comment parsing (`github-actions[bot]` or `${appSlug}[bot]`), error hashing, and telemetry receipt digest computation.
- `src/review/`: `diff-context.ts` (unified diff right-line indexer, 20-extension `EXT_TO_AGENT`, `SECURITY_TRIGGER`, `DB_TRIGGER`) and `dedup-verdict.ts` (`file::evidence` dedup, `REFUTE_MIN_CONFIDENCE = 0.8`).
- `src/routing/`: `bm25-router.ts` (`ROUTING_POLICY_VERSION = 13`, `lean@1` budget defaults: `MAX_CANDIDATES=5`, `MAX_SELECTED=8`, `MAX_CONTEXT_BYTES=32000`, `AUTO_ADMIT_MIN_BM25=20`) and `stack-detect.ts` (`PROJECT_STACK_MAPPINGS`).
- `src/logging/structured-logger.ts`: Single-line UTF-8 JSON logger with automatic secret scrubbing and sensitive key stripping.

### `@ecc-github-agents/gateway` (`packages/gateway`)
Stateless OIDC proxy plus append-only local ledger (`jose@^6.3.1`, `zod@^4.6.7`, `@ecc-github-agents/core`):

- **Endpoints:** `GET /healthz`, `GET /readyz`, `GET /v1/ledger/summary`, `POST /v1/complete`.
- **Strict `POST /v1/complete` Pipeline Order:**
  1. HTTP method guard (`405`, `Allow: POST`)
  2. Sliding-window RPM limiter (`GATEWAY_RPM_LIMIT`, default `120` -> `429`)
  3. Authentication BEFORE body read: `RS256` JWKS JWT verification (`iss`, `aud`, `exp`, `nbf`, `clockTolerance <= 30s`) + `GATEWAY_ALLOWED_REPOS` / `GATEWAY_ALLOWED_WORKFLOWS` (`401`/`403`), or constant-time `dev-loopback` token (hard-blocked in CI/production)
  4. Streaming request body cap (`<= 524,288` bytes -> `413`)
  5. JSON parse + `GatewayRequestSchema` validation (`400`)
  6. Synchronous in-process USD reservation (`pendingReservedUsd + spentUsd` vs `request.maxBudgetUsd`, `GATEWAY_PR_USD_CAP`, `GATEWAY_DAILY_USD_CAP` -> `402 BUDGET_EXCEEDED`)
  7. Outbound `redactSecrets()` across all `messages` and `systemPrefix`
  8. Upstream provider invocation (`anthropic`, `openai-compatible`, `vertex-anthropic`, `bedrock-anthropic`, `mock`) with `cache_control: { type: "ephemeral" }` on Anthropic-family `systemPrefix`, narrow retry (`<= 3` retries on `429`/`5xx`/timeout; `0` retries on `400`/`401`/`403`/`422`; never downgrades `reasoning` tier), and fail-closed `502` on malformed upstream payloads
  9. Authoritative cost calculation, SHA-256 `TelemetryReceiptV1`, and `0o600` JSONL ledger append (`JsonlLedgerStore`, rotates at `50 MB` keeping up to `3` archives)

### `@ecc-github-agents/cli` (`packages/cli`)
Deterministic `ecc-ci` CLI and ESM SDK (`js-yaml@^4.3.3`, `zod@^4.6.7`, `@ecc-github-agents/core`):

- **9 Subcommands:** `static-gates`, `plan`, `tdd-red`, `tdd-green`, `build-fix`, `review-dimension`, `verify-findings`, `memory-compact`, `init`.
- **Shared Runtime Components:**
  - `GatewayClient`: enforces `https://` (loopback `http://` only for `127.0.0.1`/`localhost`/`::1`), handles GitHub OIDC token acquisition (`ACTIONS_ID_TOKEN_REQUEST_URL`), validates responses with `GatewayResponseSchema`, and converts `402` into structured `BudgetExceededError` so subcommands flush partial telemetry (`budgetExceeded: true`) and exit `1`.
  - `EccAssetLoader`: loads agents, skills, rules, and manifests from `ECC_ASSETS_DIR` (`/opt/ecc-assets` inside `ecc-ci-runner`) with clean fallback to built-in `@ecc-github-agents/core` templates when unset.
  - `ContextGate`: monitors token occupancy (`ECC_CONTEXT_GATE_MODE=enforce|warn`), trims low-priority context at `>= 90%`, and checkpoints/exits `2` at `>= 96%` under `enforce`.

---

## 4. Partitioned Persistence & Canonical Schemas (Zero `actions/cache`)

`actions/cache` is banned repository-wide to eliminate cross-branch cache poisoning. State is cleanly partitioned across three integrity-checked stores:

| Store | Schema ID / Contract | Integrity Control |
|---|---|---|
| **Operational Pipeline State** | `ecc.pipeline.state.v1` (`PipelineStateSchema`) | Stored in GitHub issue comments authored strictly by `github-actions[bot]` or `${appSlug}[bot]`; `PLAN_READY` state verified via `planSha256` |
| **Team Knowledge Memory** | `ecc.memory.v1` (`MemoryEntrySchema`) | Markdown + YAML frontmatter under `.ecc/memory/team/mem_*.md` (`scope: "team"`, `trust: "unreviewed"`, 40-char `sourceCommitSha`, zero BiDi, zero secrets); requires human PR merge (Gate 3) |
| **Gateway Spend Ledger** | `ecc.state-store.v1` (`StateStoreLedgerRowSchema`) | Append-only `0o600` JSONL on gateway storage (`GATEWAY_LEDGER_PATH`) with `TelemetryReceiptSchema` SHA-256 digests |

Inter-step wire artifacts validated across CLI and workflows: `IssueInputSchema` (`issue.json`), `PlanOutputSchema`, `RedManifestSchema`, `ReviewContextSchema` (`context.json`), `FINDINGS_SCHEMA`, `DimensionFindingsArtifactSchema`, `VERDICT_SCHEMA`, and `TelemetrySummarySchema`.

---

## 5. Upstream `affaan-m/ECC` (`v2.2.3`) Reconciliation

`ecc-github-agents` pins and attributes [Everything Claude Code (`affaan-m/ECC`)](https://github.com/affaan-m/ECC) (`v2.2.3`, MIT License; see [NOTICE](../NOTICE)):

1. **Bundled Upstream Assets (`docker/Dockerfile.ecc-ci`):** The `assets` build stage packs `ecc-universal@2.2.3` with `--ignore-scripts` and installs `agents/`, `skills/`, `rules/`, `hooks/`, `manifests/`, and `schemas/` into `/opt/ecc-assets` (`ECC_ASSETS_DIR`), giving `ecc-ci` access to the full upstream agent/skill/rule catalog and `lean@1` context profile.
2. **Native TypeScript Parity (`@ecc-github-agents/core`):** Because the published `ecc-universal@2.2.3` npm tarball omits four CI-critical upstream scripts (`validate-workflow-security.js`, `check-unicode-safety.js`, `orch-review.workflow.js`, and `project-stack-mappings.json`), `@ecc-github-agents/core` implements strict, unit-tested TypeScript equivalents with full behavioral parity plus `config-protection.js` basename guards and BM25 `ROUTING_POLICY_VERSION = 13`.

---

## 6. Immutable Container Packaging

Both runtime images (`docker/Dockerfile.ecc-ci` and `docker/Dockerfile.ecc-gateway`) are multi-stage `node:22-bookworm-slim` builds running as non-root `USER 10001:10001` (`HOME=/tmp`) with exec-form `ENTRYPOINT`, `npm ci --ignore-scripts`, `npm prune --omit=dev --ignore-scripts`, read-only `/app` (`chmod -R a-w,a+rX`), and zero `curl`/`wget`/`sudo`/`python3`/`gcc`/`make`. `ecc-llm-gateway` additionally excludes `git` and implements its Docker `HEALTHCHECK` with Node's built-in `fetch`.
