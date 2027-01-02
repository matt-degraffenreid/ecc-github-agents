# Batch Audit Results: `02-coding-agent-products-p1`

- **Batch ID:** `02-coding-agent-products-p1`
- **Category:** `coding-agent-products` — Coding agent products, Part 1/2
- **Project Count:** `16`
- **Verdict Summary:** `ADOPT: 1 | ABSORB: 7 | REJECT: 8`

---

### DeepSeek Harness (`deepseek-ai/deepseek-harness`)

- **URL:** https://github.com/deepseek-ai/deepseek-harness
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `TypeScript` (monorepo with `native/` directory; root `package.json` requires `node: "^24.22.3 || >=26.13.1"`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three directly extractable headless harness primitives: (1) **Text spill-to-locator** (`packages/spill/`), which automatically offloads oversized tool/test outputs above `maxInlineTokens` to local storage and injects a compact locator + retrieval instruction into model context (falling back cleanly on storage error); (2) **Monotonic pre-tool guard pipeline** (`docs/tool-execution-pipeline.md`), where registered guards may only `deny` or `abstain` (never elevate privileges) and unhandled throws fail closed into normalized tool errors; and (3) **Loop-hygiene guards** (`packages/guard/repeat-tool-reminder` and `packages/guard/timeout-policy`), detecting identical repeated tool invocations and enforcing per-tool timeouts without burning turns. (Cannot ADOPT due to Node 24/26 engine requirement, `native/` directory, and explicit developer-preview breaking churn.)
- **Where to look:** `docs/tool-execution-pipeline.md`, `docs/agent-lifecycle.md`, `packages/spill/README.md`, `packages/guard/README.md`, `packages/compaction/README.md`
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts` (spill oversized logs/files instead of dropping whole segments), `packages/cli/src/commands/build-fix.ts` (bounded `failure.log` locator retrieval), and a new pre/post-tool execution guard pipeline in `packages/cli/src/commands/`

---

### opencode (`anomalyco/opencode`)

- **URL:** https://github.com/anomalyco/opencode
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `Rust` (`64.3 MB` Rust / `44.2 MB` TypeScript hybrid Bun monorepo)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavy Rust+Bun interactive TUI/desktop suite (`packages/desktop`, `packages/ai-rs`, `bun.lock`) with host-only tool execution and interactive permission prompts; its compaction and pre/post tool-hook patterns are more cleanly isolated in `earendil-works/pi`, `deepseek-ai/deepseek-harness`, and `openai/codex`.

---

### Codex (`openai/codex`)

- **URL:** https://github.com/openai/codex
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three battle-tested execution-plane controls: (1) **Fail-closed Linux Bubblewrap (`bwrap`) + PID namespace + credential-file sandbox** enforcing `read-only` / `workspace-write` boundaries with network disabled by default, failing closed whenever OS enforcement cannot be established; (2) **Structured `apply_patch` diff format and fuzzy sequence seeker** replacing brittle whole-file overwrites; and (3) **Declarative `execpolicy` + `PreToolUse`/`PostToolUse` hook engine** supporting input rewriting, `permissionDecision: "deny"`, and output spilling. (Cannot ADOPT as a Rust binary CLI that manages its own provider auth instead of our OIDC gateway.)
- **Where to look:** `codex-rs/linux-sandbox/src/bwrap.rs`, `codex-rs/sandboxing/src/linux_policy.rs`, `codex-rs/sandboxing/src/linux_pid_namespace.rs`, `codex-rs/apply-patch/src/parser.rs`, `codex-rs/apply-patch/src/seek_sequence.rs`, `codex-rs/execpolicy/src/execpolicycheck.rs`, `codex-rs/hooks/src/config_rules.rs`, `codex-rs/hooks/src/output_spill.rs`
- **Target module/layer in our repo:** `actions/red-proof-gate/red-proof.mjs` and `.github/workflows/reusable-agent-tdd.yml` (sandboxed Plane 3 test execution), `packages/core/src/schemas/index.ts` (structured patch schema replacing whole-file `ProposedFileEditSchema`), and `packages/cli/src/commands/tdd-red.ts` / `tdd-green.ts`

---

### pi (`earendil-works/pi`)

- **URL:** https://github.com/earendil-works/pi
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified via GitHub API and npm registry; catalog had `unknown`)
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ADOPT`
- **Confidence:** `Medium`
- **Integration surface:** `library` — specifically the narrow, published pure-ESM sub-packages `@earendil-works/pi-telemetry@1.12.0` and `@earendil-works/pi-mcp@1.12.0` ONLY (do **not** adopt `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, or `@earendil-works/pi-ai`, which pull in native/provider SDKs and duplicate our OIDC gateway).
- **License & stack compatibility:** Verified `MIT` on GitHub and npm; `"type": "module"`, pure TypeScript/JS with zero native `node-gyp` bindings and zero `install`/`preinstall`/`postinstall` scripts (`npm ci --ignore-scripts` safe). `@earendil-works/pi-telemetry@1.12.0` has **0 runtime dependencies**; `@earendil-works/pi-mcp@1.12.0` has only 2 pure-JS dependencies (`@earendil-works/pi-schema@1.12.0` [0 deps, MIT] and `cross-spawn@7.1.2` [MIT, pure-JS transitive deps: `which`, `path-key`, `shebang-command`]). **Constraint:** packages declare `engines.node: ">=22.19.0"` (a patch-level floor above our repo's `>=22.0.0`).
- **What it replaces or adds in our repo:** Closes **Gap 7** (zero tracing/span propagation) via `@earendil-works/pi-telemetry`'s callback-based `TelemetryContext` / `TelemetrySpan`, `NOOP_TELEMETRY_CONTEXT`, cross-process propagation/span links, and `InMemoryTelemetryContext` (pluggable into OTel later without adding `@opentelemetry/*` bloat to `packages/core` and `packages/gateway`), and closes **Gap 1** (zero MCP support) via `@earendil-works/pi-mcp`'s `McpClient`, `StdioTransport`, `StreamableHttpTransport` (with injectable `fetch` for our OIDC gateway / egress controls), and built-in `output-limit.ts` truncation. (As a bonus architectural reference, also inspect `packages/coding-agent/docs/session-format.md` for its `id`/`parentId` branching JSONL checkpoint format.)
- **Adoption risk:** (1) `engines.node: ">=22.19.0"` under our `.npmrc` `engine-strict=true` requires pinning CI/Dockerfile runners to Node `>=22.19.0` (verify current runner Node patch version before adding); (2) `pi-mcp`'s `StdioTransport` spawns local child processes, so Plane 2 review must keep MCP disabled (`ECC_ALLOWED_TOOLS=NONE`) and Plane 3 must only attach vetted, sandboxed MCP servers; (3) `pi` iterates quickly (`1.12.0`) — pin exact versions and verify `npm audit signatures` on lockfile updates.

---

### Gemini CLI (`google-gemini/gemini-cli`)

- **URL:** https://github.com/google-gemini/gemini-cli
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two high-value mechanisms not covered elsewhere in this batch: (1) **ConSecA contextual runtime safety / prompt-injection checker & policy engine** — a versioned `SafetyCheckInput` (`protocolVersion: "1.0.0"`) protocol that pairs conversation turn history with the proposed tool call, generates task-scoped security constraints, and enforces them fail-closed alongside deterministic shell-safety/policy rules before execution; and (2) **Behavioral evals framework with LLM-as-judge** (`evals/`), testing whether the model *chooses* the right tool/action (e.g., `frugalReads`, `automated-tool-use`, `auto_memory_contract`) distinct from unit/integration tests. (Cannot ADOPT: `@google/gemini-cli-core` pulls 70 runtime dependencies including `@google/genai`/`@grpc/grpc-js`, and README notes Enterprise Code Assist scope and non-optimization for Gemini 4+.)
- **Where to look:** `packages/core/src/safety/protocol.ts`, `packages/core/src/safety/conseca/policy-generator.ts`, `packages/core/src/safety/conseca/policy-enforcer.ts`, `packages/core/src/policy/policy-engine.ts`, `packages/core/src/policy/shell-safety.test.ts`, `evals/README.md`, `evals/llm-judge.ts`, `evals/automated-tool-use.eval.ts`, `evals/frugalReads.eval.ts`
- **Target module/layer in our repo:** `packages/core/src/security/` (new runtime prompt-injection & pre-tool contextual policy checker), `packages/cli/src/commands/` (pre-tool safety hook integration), and a new `evals/` behavioral evaluation suite complementing `packages/cli/test/`

---

### OpenHands (`OpenHands/OpenHands`)

- **URL:** https://github.com/OpenHands/OpenHands
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified in `LICENSE` and GitHub API; catalog had `restricted ((multi-license))`)
- **Primary Language:** `TypeScript` (`18.3 MB` TypeScript / `63 KB` Python)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Repository is now the React/Electron `@openhands/agent-canvas` GUI frontend (`docs/architecture.md` explicitly states it does not execute actions, sandbox, or run automations—those live in a separate `OpenHands/software-agent-sdk` repo), falling outside our headless CI-native scope.

---

### Cline (`cline/cline`)

- **URL:** https://github.com/cline/cline
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive VS Code/JetBrains extension and bloated `@cline/core` SDK (25+ deps including `@opentelemetry/*`, `simple-git`, `jiti`, `ollama`, `ws`) built around step-gated human approval with no built-in OS sandbox and partially disabled smoke evals (`evals/ARCHITECTURE.md`).

---

### Open Interpreter (`openinterpreter/openinterpreter`)

- **URL:** https://github.com/openinterpreter/openinterpreter
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Rust` (catalog tagged `python`)
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Downstream Rust fork of `openai/codex` (`FORK_DELTA.md` tracks `codex-rs/`/`codex-cli/` rebranding and open-weight model presets like Kimi/DeepSeek/Qwen), contributing no distinct CI/harness mechanism beyond upstream `openai/codex`.

---

### goose (`aaif-goose/goose`)

- **URL:** https://github.com/aaif-goose/goose
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Rust desktop/CLI agent with host-only execution (no OS container/namespace sandbox, static `permission.yaml` rather than programmable hooks); its context summarization (`crates/oi-kit-context-management/`) and Harbor eval runner (`evals/harbor/`) are better sourced from TypeScript harnesses in this batch.

---

### oh-my-pi (`can1357/oh-my-pi`)

- **URL:** https://github.com/can1357/oh-my-pi
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `TypeScript` (hybrid Bun + Rust N-API crates under `crates/natives`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three uniquely sharp edit-and-context mechanisms: (1) **Hash-anchored line editing (`hashline`)**, tagging read lines with short content hashes (`line:hash`) and rejecting mismatched anchors with structured recovery hints—eliminating both whole-file JSON overwrites and brittle whitespace-sensitive search/replace; (2) **Write-through LSP diagnostics ledger**, querying project-local language servers automatically after edits so type/compiler errors feed directly into the write loop without waiting for full CI builds; and (3) **Mechanical content elision (`shake`) + pruning**, deterministically trimming verbose historical tool payloads before invoking LLM summarization. (Cannot ADOPT due to Bun runtime and Rust native addon bindings in `crates/natives`.)
- **Where to look:** `crates/edit/src/modes/hashline/format.rs`, `crates/edit/src/modes/hashline/patcher.rs`, `crates/edit/src/modes/hashline/mismatch.rs`, `packages/coding-agent/src/lsp/writethrough.ts`, `packages/coding-agent/src/lsp/diagnostics-ledger.ts`, `docs/lsp-config.md`, `packages/agent/src/compaction/shake.ts`, `packages/agent/src/compaction/pruning.ts`, `docs/compaction.md`
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` (hash-anchored patch edit schema), `packages/cli/src/commands/tdd-red.ts` / `tdd-green.ts` / `build-fix.ts` (write-through diagnostics feedback), and `packages/cli/src/context/context-gate.ts` (mechanical content elision before hard-stop)

---

### Codewhale (`codewhale-hq/Codewhale`)

- **URL:** https://github.com/codewhale-hq/Codewhale
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two directly transferable audit and authorization designs: (1) **Deterministic session `/receipts` ledger synthesis** (`docs/RECEIPTS.md`), compiling an ordered, PR-comment-ready execution receipt directly from existing runtime/ledger records (files edited with `+N/-M`, commands run + exit codes, MCP calls, policy approvals/denials/blocks, and token/cost totals); and (2) **Two-tier `Auto-Review` tool authorization + `.git` write guard** (`docs/AUTO_REVIEW.md`, `crates/execpolicy/`, `crates/sandbox/src/git_guard.rs`), applying deterministic command-safety rules first (catching shell pipes, `.git` tampering, read-guard violations) and escalating ambiguous calls to a secondary reviewer model—naturally extending our existing skeptic-reviewer pattern from Plane 2 PR review into Plane 3 tool authorization. (Cannot ADOPT: Rust CLI whose `action.yml` requires raw BYOK runner keys and duplicates our Plane 2 review workflow.)
- **Where to look:** `docs/RECEIPTS.md`, `docs/AUTO_REVIEW.md`, `docs/SANDBOX.md`, `crates/execpolicy/src/command_safety.rs`, `crates/execpolicy/src/canonical_action.rs`, `crates/sandbox/src/git_guard.rs`, `crates/sandbox/src/read_guard.rs`
- **Target module/layer in our repo:** `packages/gateway/src/ledger/jsonl-ledger.ts` and `packages/core/src/logging/structured-logger.ts` (receipt synthesis + per-PR ledger correlation), `packages/core/src/security/` (pre-tool `command_safety` + `.git` guard), and `.github/workflows/reusable-agent-tdd.yml` (posting structured run receipts on PRs)

---

### qwen-code (`QwenLM/qwen-code`)

- **URL:** https://github.com/QwenLM/qwen-code
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API; catalog had `unknown`)
- **Primary Language:** `TypeScript` (Node `>=22.0.0`, 29-package monorepo)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two pure-TypeScript subsystems that directly close our memory and skill-routing gaps: (1) **Auto-memory + background "dream" consolidation & locked index maintenance** (`packages/core/src/memory/`), which extracts session learnings on a cadence, anchors markdown memory files under a trusted filesystem root (`trusted-memory-filesystem.ts`), and runs a periodic "dream" compaction/deduplication pass with atomic locked index rebuilds—a direct blueprint for turning our write-only `.ecc/memory/team/mem_*.md` files into a ranked, deduplicated, staleness-pruned retrieval loop; and (2) **On-demand skill activation & curation + hook circuit breaker** (`skill-activation.ts`, `hook-circuit-breaker.ts`), avoiding eager `<=64 KB` skill dumps and bounding flaky hook failures. (Cannot ADOPT: 29-package desktop/mobile/Chrome-extension monorepo; `@qwen-code/sdk` wraps the full CLI binary.)
- **Where to look:** `packages/core/src/memory/dream.ts`, `packages/core/src/memory/dream-compaction.ts`, `packages/core/src/memory/automatic-memory-policy.ts`, `packages/core/src/memory/trusted-memory-filesystem.ts`, `packages/core/src/memory/extract-cadence.ts`, `packages/core/src/skills/skill-activation.ts`, `packages/core/src/hooks/hook-circuit-breaker.ts`
- **Target module/layer in our repo:** `packages/cli/src/commands/memory-compact.ts` and `.github/workflows/reusable-agent-memory.yml` (memory indexing, dedup, promotion, and prompt injection), `packages/core/src/routing/bm25-router.ts` (progressive skill activation), and `packages/cli/src/assets/ecc-asset-loader.ts` (circuit-broken execution of bundled `ecc-universal` hooks)

---

### crush (`charmbracelet/crush`)

- **URL:** https://github.com/charmbracelet/crush
- **Category:** `coding-agent-products`
- **SPDX License:** `FSL-1.1-MIT` (verified in `LICENSE.md`; GitHub API reports `NOASSERTION`)
- **Primary Language:** `Go`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Non-OSI source-available `FSL-1.1-MIT` license (ADOPT-incompatible) and Go Bubble Tea TUI with host-only execution whose compaction, hook, and LSP patterns are already better covered by permissive OSI repos (`openai/codex`, `earendil-works/pi`, `can1357/oh-my-pi`).

---

### vibe-kanban (`BloopAI/vibe-kanban`)

- **URL:** https://github.com/BloopAI/vibe-kanban
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API; catalog had `unknown`)
- **Primary Language:** `Rust` (Rust + SQLite + web frontend)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Explicitly sunsetting interactive Kanban GUI fleet manager (`README.md` links to shutdown announcement) with no agent loop, prompt layer, or execution sandbox—incompatible with our headless CI scope.

---

### Symphony (`openai/symphony`)

- **URL:** https://github.com/openai/symphony
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API; catalog had `unknown`)
- **Primary Language:** `Elixir`
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Its language-agnostic **`SPEC.md` orchestration and failure-recovery contract**: (1) versioned repository `WORKFLOW.md` frontmatter + strict fail-closed prompt template rendering (failing immediately on missing template variables rather than silently substituting empties); (2) explicit 5-state claim/retry state machine (`Unclaimed -> Claimed -> Running -> RetryQueued -> Released`) with bounded exponential backoff, stall detection, and startup active-run reconciliation; and (3) deterministic per-issue workspace keying (stable identifier hashing + path-containment invariants) with typed lifecycle hooks (`after_create`, `before_run`, `after_run`, `before_remove`). (Cannot ADOPT: Elixir daemon targeting Linear polling in trusted environments with sandboxing explicitly marked a non-goal.)
- **Where to look:** `SPEC.md` (§5 Workflow Specification, §7 Orchestration State Machine, §8 Polling/Scheduling/Reconciliation, §9 Workspace Management & Safety, §14 Failure Model & Recovery Strategy, §16 Reference Algorithms)
- **Target module/layer in our repo:** `packages/core/src/state/pipeline-state.ts` (durable claim/retry/checkpoint state transitions & stall/restart recovery), `packages/cli/src/commands/plan.ts` (strict fail-closed template rendering), and `.github/workflows/reusable-agent-tdd.yml` (reconciliation & lifecycle hooks)

---

### Grok Build (`xai-org/grok-build`)

- **URL:** https://github.com/xai-org/grok-build
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** SpaceXAI monorepo-synced Rust TUI/ACP runtime (`DotSlash` + internal `xai-*` gRPC/compaction/circuit-breaker crates) that adds no uniquely transferable headless CI harness pattern beyond the TypeScript and spec-first repos already absorbed in this batch.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| DeepSeek Harness | `deepseek-ai/deepseek-harness` | `coding-agent-products` | `ABSORB` | Extract text spill-to-locator (`packages/spill/`), monotonic pre-tool guards, and repeat/timeout loop hygiene; Node 24+/native preview blocks ADOPT. |
| opencode | `anomalyco/opencode` | `coding-agent-products` | `REJECT` | Heavy Rust+Bun interactive TUI/desktop suite with host-only execution; compaction and hook ideas are cleaner in `pi`, `deepseek-harness`, and `codex`. |
| Codex | `openai/codex` | `coding-agent-products` | `ABSORB` | Extract fail-closed Linux `bwrap`/PID-namespace sandboxing (`codex-rs/linux-sandbox`), `apply_patch` diff seeker, and `execpolicy`/`PreToolUse` hooks. |
| pi | `earendil-works/pi` | `coding-agent-products` | `ADOPT` | Adopt narrow MIT pure-ESM libraries `@earendil-works/pi-telemetry` (0 deps) and `@earendil-works/pi-mcp` (2 pure-JS deps) for tracing and MCP (Node `>=22.19.0`). |
| Gemini CLI | `google-gemini/gemini-cli` | `coding-agent-products` | `ABSORB` | Extract ConSecA contextual runtime safety/prompt-injection checker (`packages/core/src/safety/conseca/`) and LLM-judge behavioral evals (`evals/`). |
| OpenHands | `OpenHands/OpenHands` | `coding-agent-products` | `REJECT` | Now the React/Electron `@openhands/agent-canvas` GUI frontend delegating execution/sandboxing to `software-agent-sdk`, outside our headless CI scope. |
| Cline | `cline/cline` | `coding-agent-products` | `REJECT` | Interactive VS Code/JetBrains extension and 25+-dep `@cline/core` SDK with step-gated approval, no OS sandbox, and partially disabled smoke evals. |
| Open Interpreter | `openinterpreter/openinterpreter` | `coding-agent-products` | `REJECT` | Downstream Rust fork of `openai/codex` (`FORK_DELTA.md`) for open-weight model presets; adds no distinct CI harness mechanism beyond upstream Codex. |
| goose | `aaif-goose/goose` | `coding-agent-products` | `REJECT` | Rust desktop/CLI agent with host-only execution (no OS sandbox, static `permission.yaml`), redundant with stronger TS harness references in this batch. |
| oh-my-pi | `can1357/oh-my-pi` | `coding-agent-products` | `ABSORB` | Extract hash-anchored line editing (`hashline`), write-through LSP diagnostics ledger, and mechanical `shake` elision; Bun+Rust natives block ADOPT. |
| Codewhale | `codewhale-hq/Codewhale` | `coding-agent-products` | `ABSORB` | Extract deterministic session `/receipts` audit summaries and two-tier `Auto-Review` rule+model tool authorization with `.git` write guard. |
| qwen-code | `QwenLM/qwen-code` | `coding-agent-products` | `ABSORB` | Extract auto-memory background "dream" consolidation/index rebuilds (`packages/core/src/memory/dream.ts`), on-demand skill activation, and hook circuit breaker. |
| crush | `charmbracelet/crush` | `coding-agent-products` | `REJECT` | Non-OSI source-available `FSL-1.1-MIT` license and Go Bubble Tea TUI with host-only execution; patterns already covered by OSI repos. |
| vibe-kanban | `BloopAI/vibe-kanban` | `coding-agent-products` | `REJECT` | Sunsetting interactive Kanban GUI fleet manager (`README.md` announces shutdown) with no agent loop, prompt layer, or sandbox. |
| Symphony | `openai/symphony` | `coding-agent-products` | `ABSORB` | Extract language-agnostic `SPEC.md` `WORKFLOW.md` contract, fail-closed prompt templating, 5-state claim/retry machine, and workspace lifecycle hooks. |
| Grok Build | `xai-org/grok-build` | `coding-agent-products` | `REJECT` | SpaceXAI monorepo-synced Rust TUI/ACP runtime (`DotSlash` + `xai-*` crates) adding no unique headless CI pattern beyond absorbed TS/spec repos. |
