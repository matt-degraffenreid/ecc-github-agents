# Batch Audit Report: `09-multi-agent-p2`

- **Batch ID:** `09-multi-agent-p2`
- **Category:** `multi-agent` — Multi-agent and orchestration, Part 2/2
- **Project Count:** `14`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 9 | REJECT: 5`

---

### Orkas (`Orkas-AI/Orkas`)

- **URL:** https://github.com/Orkas-AI/Orkas
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `JavaScript` (with TypeScript in `src/core-agent/src/`)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Orkas cannot be adopted (it is a CommonJS Electron desktop app), but its headless `core-agent` implements three directly portable pure-TypeScript controls: (1) a two-tier run-scoped spin/stall guard (`completedRepeatKey` hashes normalized tool call + verified zero-progress completed outcome, excluding unmeasured subprocess effects/errors/aborts, warning first and hard-stopping only after delivered feedback + 2 unchanged exact rounds, while keeping near-duplicate matching WARN-only and separating a non-terminating progress governor for exploration vs. stall); (2) a pure-arithmetic compaction budget allocating 60% of usable request room to active checkpoints (borrowing unused room from the remaining 40% after subtracting measured history occupancy) plus a 1/6 growth reserve; and (3) a typed `add`/`update`/`delete` patch applier (`apply-patch`) with SHA-hashed `ApplyPatchSnapshot` verification.
- **Where to look:** `src/core-agent/src/agent/loop-guards.ts`, `src/core-agent/src/agent/repeat-evidence.ts`, `src/core-agent/src/agent/context-budget.ts`, `src/core-agent/src/tools/apply-patch.ts`
- **Target module/layer in our repo:** `packages/core/src/state/pipeline-state.ts` (replace brittle `errorHash` stall-breaking with evidence-backed spin/progress guards), `packages/cli/src/context/context-gate.ts` (upgrade coarse `bytes/4` whole-segment dropping with reserved-room compaction budgeting), and `packages/core/src/schemas/index.ts` + `packages/cli/src/commands/{tdd-red.ts,tdd-green.ts,build-fix.ts}` (replace whole-file JSON overwrites with hash-verified patch operations).

---

### AG2 (`ag2ai/ag2`)

- **URL:** https://github.com/ag2ai/ag2
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavyweight Python conversational multi-agent suite (`AgentOS`, AutoGen fork) misaligned with headless deterministic GitHub Actions CI, with its concrete enterprise harness mechanisms (checkpointing, middleware, IFC security, OTel) more cleanly realized in `microsoft/agent-framework`.

---

### HarnessRouter (`HarnessRouter/harnessrouter`)

- **URL:** https://github.com/HarnessRouter/harnessrouter
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (Python server wrapping raw-key agent CLIs, duplicating our OIDC gateway), but contains three sharp infrastructure mechanisms: (1) a lightweight Linux classic-BPF seccomp launcher (`x86_64` & `aarch64`) installed before `execv` that rejects `socket(2)` for every address family except `AF_UNIX` with `EACCES` (blocking internet, DNS, and even host loopback where the gateway listens) and is inherited by every child process; (2) strict W3C `traceparent`/`tracestate` propagation across gateway → runner → model relay (generating child span IDs while preserving trace ID and sampled flag) that explicitly strips `baggage` and other headers so caller metadata never leaks to upstream LLM providers; and (3) a read-only shared `/env/<name>` environment contract separated from per-turn checkpointed working-directory tarballs with dependency directories excluded.
- **Where to look:** `runner/no_network.py`, `runner/tracecontext.py`, `docs/environments.md`, `protocol/README.md`
- **Target module/layer in our repo:** `actions/red-proof-gate/red-proof.mjs` and `.github/workflows/reusable-agent-tdd.yml` (enforce seccomp network-off execution around LLM-generated tests in Plane 3), `packages/gateway/src/server-complete.ts` + `packages/cli/src/client/gateway-client.ts` + `packages/core/src/logging/structured-logger.ts` (propagate sanitized W3C `traceparent`/`tracestate` without `baggage` leakage).

---

### Agent Teams AI (`777genius/agent-teams-ai`)

- **URL:** https://github.com/777genius/agent-teams-ai
- **Category:** `multi-agent`
- **SPDX License:** `AGPL-3.0` (verified via GitHub API; catalog listed generic `open-source`)
- **Primary Language:** `TypeScript`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** `AGPL-3.0`-licensed (ADOPT-incompatible) Electron desktop kanban-board GUI coordinating external local coding CLIs with no unique headless CI harness mechanism.

---

### zeroshot (`the-open-engine/zeroshot`)

- **URL:** https://github.com/the-open-engine/zeroshot
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (Rust engine wrapping local subscription CLIs), but offers three high-discipline deterministic orchestration patterns: (1) engine-enforced typed directed cyclic graphs where agents cannot add steps or raise retry limits, paired with a caller-owned credential-free delivery validation hook receiving `openengine.delivery-validation/v1` JSON (stage, exact head/tree, trusted base) and returning strictly one of four verdicts (`accepted`, `pending`, `repair`, `refused`); (2) a postmortem-only active memory lifecycle where worker agents never write lessons directly—instead, post-run maintenance splits *Graph maintenance* and *Repository maintenance* (reconciling existing lessons against authoritative repo files with strict scope isolation) from *Graph discovery*; and (3) opaque immutable checkpoint IDs backed by host-owned workspace storage so callers never pass paths or provider session state.
- **Where to look:** `docs/concepts/graphs.md`, `docs/concepts/execution.md`, `docs/concepts/delivery-validation.md`, `docs/reference/active-memory.md`, `zeroshot/src/native_v2_checkpoints.rs`, `zeroshot/src/active_memory.rs`
- **Target module/layer in our repo:** `packages/cli/src/commands/memory-compact.ts` and `.github/workflows/reusable-agent-memory.yml` (upgrade write-only unreviewed `.ecc/memory/team/mem_*.md` into scope-isolated postmortem reconciliation & retrieval), `packages/core/src/state/pipeline-state.ts` (opaque checkpoint IDs and deterministic bounded repair routing), and `.github/workflows/reusable-agent-tdd.yml` (4-verdict credential-free delivery gate).

---

### Desplega Agent Swarm (`desplega-ai/agent-swarm`)

- **URL:** https://github.com/desplega-ai/agent-swarm
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `TypeScript`
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (Bun-first `"packageManager": "bun@1.5.0"` with `"trustedDependencies": ["esbuild", "unrs-resolver"]` and a sprawling company OS UI/Slack/Postgres suite), but its TypeScript codebase exposes three directly portable mechanisms: (1) a Node OpenTelemetry setup (`@opentelemetry/api` + OTLP HTTP trace/metric exporters + event-loop delay monitoring) paired with a code-generated typed telemetry event contract (`catalog.json`, `types.gen.ts`); (2) a scenario × harness-config matrix evaluation harness combining deterministic assertions with rubric-based LLM judges (`OutcomeSpec v2`) and per-sandbox credential isolation; and (3) three-lifetime shared context scoping (`CONTEXT_PREAMBLE_MAX_TOKENS`-capped parent→child preambles) with an automatic-task memory gate that excludes scheduled/heartbeat/health-check noise from compounding memory, plus multi-provider `model-routing`.
- **Where to look:** `src/otel-impl.ts`, `src/telemetry-contract/catalog.json`, `src/telemetry-contract/types.gen.ts`, `apps/evals/README.md`, `apps/evals/SCENARIO-AUTHORING.md`, `docs/shared-context-patterns.md`, `src/memory/automatic-task-gate.ts`, `packages/model-routing/src/default-route.ts`
- **Target module/layer in our repo:** `packages/gateway/src/server.ts` + `packages/core/src/logging/structured-logger.ts` (add OTel traces/metrics and a typed telemetry catalog), `packages/gateway/src/providers/` (multi-provider failover routing), `packages/cli/src/commands/memory-compact.ts` (trust/source gating and token-capped task-chain preambles), and a new CI eval suite complementing `packages/cli/test/`.

---

### CUGA (`cuga-project/cuga-agent`)

- **URL:** https://github.com/cuga-project/cuga-agent
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (Python/LangGraph runtime), but provides three strong control-plane patterns: (1) routing native function-calling turns through a single sandboxed execution choke point (`fc-through-sandbox`) so tool approval, pre-execute `VERIFY` gating, output trimming, timeouts, and budgets are enforced once rather than duplicated per tool runner; (2) a structured policy enactment engine and `ToolGuard` runtime emitting typed `PolicyDecisionStage`/`PolicyDecisionOutcome` records wired to OTel hooks (`checks_policies`, `policy_decided`, `policy_failed`), paired with a 9-stage lifecycle hook registry (`before_llm_call`, `after_plan`, `before_tool_call`, `after_tool_call`, etc.); and (3) a pluggable pre-turn tool shortlister that narrows the active tool/skill set before prompting.
- **Where to look:** `docs/design/fc-through-sandbox.md`, `src/cuga/backend/cuga_graph/policy/enactment.py`, `src/cuga/backend/cuga_graph/policy/tool_guard/tool_guard_runtime.py`, `src/cuga/backend/hooks/registry.py`, `docs/design/pluggable-shortlister.md`, `docs/design/native-otel.md`
- **Target module/layer in our repo:** `packages/core/src/security/` + `packages/cli/src/assets/ecc-asset-loader.ts` (activate unused `ecc-universal` lifecycle hooks as a pre/post-tool policy engine), `packages/gateway/src/server-complete.ts` + `packages/cli/src/commands/` (single verified choke point when adding `tools`/`tool_use` loops), and `packages/core/src/routing/bm25-router.ts` (pre-turn tool/skill shortlisting).

---

### fractal (`plasma-ai/fractal`)

- **URL:** https://github.com/plasma-ai/fractal
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Cannot be adopted (Python CLI wrapper around local coding-agent CLIs), but its minimal relational run-ledger schema (`nodes`, `runs` linked via `parent_run_id`, `iters`) and `Cost.remaining(run_id, iter_id, step_id)` budget query cleanly model subtree-shared per-run ceilings (`max_cost`), per-iteration (`max_iter_cost`), and per-step (`max_step_cost`) caps alongside git-worktree ref-length hygiene and strict settings-key validation.
- **Where to look:** `fractal/core/schema.sql`, `fractal/core/cost.py`, `fractal/core/worktree.py`
- **Target module/layer in our repo:** `packages/gateway/src/budget/rate-and-budget.ts` and `packages/gateway/src/ledger/jsonl-ledger.ts` (persist PR/run/step hierarchy so `prSpent` hydrates durably across gateway restarts instead of resetting in-process `Map`s) and `packages/core/src/state/pipeline-state.ts` (per-run/iteration/step cost accounting).

---

### Claudexor (`razzant/claudexor`)

- **URL:** https://github.com/razzant/claudexor
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (requires `"engines": { "node": ">=24.15.0" }` vs. our Node `>=22.0.0`, is a local-first subscription-account rotator for external CLIs, and retired its outer OS confinement per `docs/DELEGATED_CONFINEMENT.md`), yet its pure-TypeScript packages implement three directly portable high-rigor mechanisms: (1) a single-owner typed apply gate requiring a successful `DecisionRecord`, a unified-diff `WorkProduct` bound by SHA-256 hash to the verified repo root (`parseUnifiedDiff`), and path-level policy checks (`DEFAULT_REQUIRE_HUMAN_PATHS` for auth/billing/migrations/secrets/`.github/workflows/**`); (2) a uniform fail-closed `mandatory_files` `ContextPack` preflight with `realpathSync` symlink checks (`contextSymlinkDenyReason`) shared identically across ask/plan/agent modes; and (3) a deterministic `SealedReviewEnvelope` separating blocking severities (`BLOCK`, `FIX_FIRST`, `NEEDS_HUMAN`, `INSUFFICIENT_EVIDENCE`) from advisory ones (`WARN`, `NIT`, `OUT_OF_SCOPE`) with explicit malformed-finding counts.
- **Where to look:** `packages/delivery/src/gate.ts`, `packages/delivery/src/publication-gate.ts`, `packages/policy/src/policy.ts`, `packages/context/src/contextpack.ts`, `packages/context/src/atlas.ts`, `packages/review/src/sealedReviewEnvelope.ts`
- **Target module/layer in our repo:** `packages/core/src/security/path-guard.ts` + `packages/cli/src/commands/{tdd-red.ts,tdd-green.ts,build-fix.ts}` (hash-bound unified-diff apply gate and human-approval path globs), `packages/cli/src/commands/plan.ts` (fail-closed mandatory context pack + repo atlas), and `packages/core/src/review/dedup-verdict.ts` + `packages/cli/src/commands/verify-findings.ts` (sealed review severity taxonomy and malformed-output accounting).

---

### Microsoft Agent Framework (`microsoft/agent-framework`)

- **URL:** https://github.com/microsoft/agent-framework
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `Python` (also `.NET` and `Go` SDKs)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (Python/.NET/Go SDK with no Node/TypeScript runtime), but delivers three foundational patterns closing our highest-severity gaps: (1) **FIDES** deterministic Information-Flow Control (IFC) prompt-injection defense tracking per-message and per-content-item integrity (`UNTRUSTED`) and confidentiality labels, automatic variable hiding (`inspect_variable`, `quarantined_llm`), `max_allowed_confidentiality` exfiltration prevention, and native parsing of GitHub MCP `_meta.ifc` (`X-MCP-Features: ifc_labels`); (2) serializable superstep `WorkflowCheckpoint` snapshots enabling deterministic resume after budget/context halts, paired with `FunctionMiddleware`/`AgentMiddleware` `call_next()` short-circuiting for pre/post-tool security enforcement; and (3) first-class OpenTelemetry GenAI instrumentation (`AgentTelemetryLayer`, `ChatTelemetryLayer`) with explicit `enable_sensitive_telemetry` redaction controls.
- **Where to look:** `docs/features/FIDES_IMPLEMENTATION_SUMMARY.md`, `python/packages/core/agent_framework/security.py`, `python/packages/core/agent_framework/_workflows/_checkpoint.py`, `python/packages/core/agent_framework/_middleware.py`, `python/packages/core/agent_framework/observability.py`
- **Target module/layer in our repo:** `packages/core/src/security/` + `packages/cli/src/commands/{review-dimension.ts,plan.ts,tdd-red.ts,tdd-green.ts}` (IFC integrity/confidentiality labeling for untrusted GitHub issues/PR diffs and pre/post-tool middleware short-circuiting), `packages/core/src/state/pipeline-state.ts` + `packages/cli/src/context/context-gate.ts` (superstep checkpoint/resume after exit-2 or HTTP 402), and `packages/gateway/src/server-complete.ts` (OTel GenAI telemetry layer with secret-safe defaults).

---

### AgentRL (`THUDM/AgentRL`)

- **URL:** https://github.com/THUDM/AgentRL
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python/Ray multi-turn reinforcement-learning model-training suite (GRPO/PPO rollout and actor workers) for optimizing LLM weights—wrong domain and ecosystem for an inference-only GitHub Actions CI pipeline.

---

### GraphCode (`scgopi/GraphCode`)

- **URL:** https://github.com/scgopi/GraphCode
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (verified via live `LICENSE` and GitHub API; catalog listed outdated `FSL-1.1-MIT`)
- **Primary Language:** `Swift`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Platform-locked macOS 15+ Apple Silicon SwiftUI visual canvas and `launchd` daemon multiplexing live interactive CLI terminals; its typed graph/loop-termination ideas are more cleanly transferable for headless CI from `the-open-engine/zeroshot`.

---

### Hub (`icons8/hub`)

- **URL:** https://github.com/icons8/hub
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Python` (3.12+ standard library only)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot be adopted (Python stdlib interactive browser/Telegram session dispatcher for local Claude Code/Codex processes), but provides two clean, minimal, stdlib-only hardening patterns: (1) fail-closed `PreToolUse` scope hooks (`critic_guard.py` restricts read-only reviewers strictly to `Read`/`Grep`/`Glob` on paths enumerated in their request scope—refusing on missing scope or any doubt—and `spec_guard.py` restricts spec-mode executors to editing only the declared spec file via a fail-closed state projection); and (2) a single-writer append-only JSONL event journal (`seq`, `ts`, `src`, `type`, `entity`, `data`) with torn-tail recovery (skipping an incomplete final line on read and truncating it before the next write) and known-key redaction.
- **Where to look:** `hooks/critic_guard.py`, `hooks/spec_guard.py`, `core/journal.py`
- **Target module/layer in our repo:** `packages/core/src/security/path-guard.ts` + `packages/cli/src/commands/{review-dimension.ts,plan.ts,tdd-red.ts,tdd-green.ts}` (enforce fail-closed read-scope and plan-scope pre-tool guards once tool loops are enabled) and `packages/gateway/src/ledger/jsonl-ledger.ts` (add torn-tail truncation recovery on restart to our `0o600` JSONL ledger).

---

### Agent Barn (`aai-labs/agent-barn`)

- **URL:** https://github.com/aai-labs/agent-barn
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavyweight Python/Kubernetes Helm chat-ops control plane (Slack/Teams/Telegram/Discord) provisioning per-agent model keys, violating our stateless zero-key GHA CI runner model while duplicating our existing gateway budget and audit ledger.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| Orkas | `Orkas-AI/Orkas` | `multi-agent` | `ABSORB` | Pure-TS two-tier spin/repeat guards (`completedRepeatKey`), pure-arithmetic checkpoint context budgeting, and hash-verified `apply-patch`. |
| AG2 | `ag2ai/ag2` | `multi-agent` | `REJECT` | Heavyweight Python conversational `AgentOS` suite misaligned with headless CI and superseded by `microsoft/agent-framework`. |
| HarnessRouter | `HarnessRouter/harnessrouter` | `multi-agent` | `ABSORB` | Linux classic-BPF seccomp `AF_UNIX`-only network blocker (`no_network.py`) and `baggage`-stripping W3C `traceparent` relay propagation. |
| Agent Teams AI | `777genius/agent-teams-ai` | `multi-agent` | `REJECT` | `AGPL-3.0`-licensed Electron desktop kanban GUI wrapping local coding CLIs; license-incompatible and non-CI. |
| zeroshot | `the-open-engine/zeroshot` | `multi-agent` | `ABSORB` | Engine-enforced cyclic graphs, credential-free 4-verdict delivery validation hook, postmortem-only scope-isolated memory maintenance, and opaque checkpoint IDs. |
| Desplega Agent Swarm | `desplega-ai/agent-swarm` | `multi-agent` | `ABSORB` | TypeScript Node OTel/OTLP setup + typed telemetry catalog, matrix eval harness (`OutcomeSpec v2`), and noise-gated compounding memory. |
| CUGA | `cuga-project/cuga-agent` | `multi-agent` | `ABSORB` | Unified sandboxed function-calling choke point (`fc-through-sandbox`), ToolGuard/policy enactment + 9-stage hook registry, and pluggable tool shortlister. |
| fractal | `plasma-ai/fractal` | `multi-agent` | `ABSORB` | Compact relational `nodes`/`runs`/`iters` SQLite schema with hierarchical subtree-shared `max_cost`/`max_iter_cost`/`max_step_cost` budget queries. |
| Claudexor | `razzant/claudexor` | `multi-agent` | `ABSORB` | Single-owner SHA-256 hash-bound unified-diff apply gate, fail-closed `mandatory_files` `ContextPack`, human-approval path globs, and `SealedReviewEnvelope`. |
| Microsoft Agent Framework | `microsoft/agent-framework` | `multi-agent` | `ABSORB` | FIDES IFC prompt-injection defense (with GitHub MCP `_meta.ifc`), superstep `WorkflowCheckpoint`, `call_next()` middleware interception, and GenAI OTel layer. |
| AgentRL | `THUDM/AgentRL` | `multi-agent` | `REJECT` | Python/Ray RL weight-training framework (GRPO/PPO) outside the scope of an inference-only GitHub Actions CI pipeline. |
| GraphCode | `scgopi/GraphCode` | `multi-agent` | `REJECT` | macOS 15+ SwiftUI terminal-multiplexer canvas + `launchd` daemon; platform-locked GUI superseded for headless CI by `zeroshot`. |
| Hub | `icons8/hub` | `multi-agent` | `ABSORB` | Fail-closed `PreToolUse` scope guards (`critic_guard.py`, `spec_guard.py`) and single-writer append-only JSONL journal with torn-tail recovery. |
| Agent Barn | `aai-labs/agent-barn` | `multi-agent` | `REJECT` | Python/Kubernetes Helm chat-ops control plane using per-agent model keys; violates zero-key CI runner invariants and duplicates gateway ledger. |
