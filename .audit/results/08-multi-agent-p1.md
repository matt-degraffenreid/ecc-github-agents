# Batch Audit Results: `08-multi-agent-p1`

- **Batch ID:** `08-multi-agent-p1`
- **Category:** `multi-agent` — Multi-agent and orchestration (Part 1/2)
- **Project Count:** `15`
- **Verdict Summary:** `ADOPT: 1 | ABSORB: 5 | REJECT: 9`

---

### MetaGPT (`FoundationAgents/MetaGPT`)
- **URL:** https://github.com/FoundationAgents/MetaGPT
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Slowed Python SOP "AI software company" framework executing unsandboxed host `exec()`/`subprocess.run()` with no tool-call lifecycle hooks, redundant with our existing structured ECC pipeline (`plan` -> `tdd-red`/`tdd-green` -> `review-dimension`).

---

### crewAI (`crewAIInc/crewAI`)
- **URL:** https://github.com/crewAIInc/crewAI
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Composite memory relevance scoring (`composite = w_semantic * semantic + w_recency * 0.5^(age_days / half_life_days) + w_importance * importance`, emitting explainable match reasons `["semantic", "recency", "importance"]`) paired with an adaptive-depth `RecallFlow` that distills queries into targeted sub-queries, applies temporal cutoffs, runs parallel multi-scope retrieval, and iteratively deepens only when confidence falls short while propagating evidence gaps.
- **Where to look:** `lib/crewai/src/crewai/memory/types.py` (`compute_composite_score`), `lib/crewai/src/crewai/memory/recall_flow.py` (`RecallState`, `RecallFlow`), `lib/crewai/src/crewai/memory/unified_memory.py`.
- **Target module/layer in our repo:** `packages/cli/src/commands/memory-compact.ts`, `packages/core/src/routing/bm25-router.ts`, and `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` — closes Gap #3 (write-only `.ecc/memory/team/mem_*.md`) by combining BM25F lexical relevance with exponential recency half-life decay and trust/importance weights (zero vector-DB dependency) to rank and inject team memories into agent prompts.

---

### autogen (`microsoft/autogen`)
- **URL:** https://github.com/microsoft/autogen
- **Category:** `multi-agent`
- **SPDX License:** `MIT` (code, `LICENSE-CODE`) / `CC-BY-4.0` (docs, `LICENSE`)
- **Primary Language:** Python
- **Tier:** `complex` (archived `2026-11-22`)
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Archived Python framework (`archived: true` on `2026-11-22`, superseded by Microsoft Agent Framework); its Docker code executor and pre-tool intervention patterns are better covered by active repositories in this batch (`openai/openai-agents-python`, `omnigent-ai/omnigent`, `open-multi-agent/open-multi-agent`).

---

### OpenManus (`FoundationAgents/OpenManus`)
- **URL:** https://github.com/FoundationAgents/OpenManus
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python general-agent Manus clone with opt-in Docker sandboxing disabled by default (`#use_sandbox = false`), ephemeral single-run memory, raw provider keys in `config.toml`, and no pre/post-tool lifecycle hooks or transferable CI harness mechanisms.

---

### herdr (`herdrdev/herdr`)
- **URL:** https://github.com/herdrdev/herdr
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Rust
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive Rust terminal multiplexer/TUI for supervising local and SSH CLI coding agents across panes; incompatible interactive workstation UX and ecosystem for a headless GitHub Actions CI pipeline.

---

### ChatDev (`OpenBMB/ChatDev`)
- **URL:** https://github.com/OpenBMB/ChatDev
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Zero-code multi-agent platform (ChatDev 2.0 / DevAll) built around a visual frontend and Python DAG server without per-tool container isolation or pre-tool policy hooks, conflicting with our headless CI scope.

---

### openai-agents-python (`openai/openai-agents-python`)
- **URL:** https://github.com/openai/openai-agents-python
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three clean, minimal-surface harness mechanisms: (1) typed pre/post-tool guardrails (`ToolInputGuardrail`/`ToolOutputGuardrail`) returning tri-state verdicts (`allow`, `reject_content` returning refusal feedback to the model without crashing the run, or `raise_exception` hard tripwire), (2) V4A structured diff patch application (`V4AFormat.apply_diff` + `WorkspaceEditor.apply_patch` bound to a validated `SandboxWorkspaceScope`) replacing fragile whole-file overwrites, and (3) two-phase memory consolidation (`SandboxMemoryGenerationManager` recording per-rollout JSONL traces, running Phase-1 extraction per rollout and Phase-2 consolidation + read-time memory prompt injection).
- **Where to look:** `src/agents/tool_guardrails.py`, `src/agents/sandbox/apply_patch.py`, `src/agents/sandbox/capabilities/tools/apply_patch_tool.py`, `src/agents/sandbox/sandboxes/docker.py`, `src/agents/sandbox/_mount_security.py`, `src/agents/sandbox/memory/{manager.py,phase_one.py,phase_two.py}`, and `src/agents/sandbox/memory/prompts/{rollout_extraction_prompt.md,memory_consolidation_prompt.md,memory_read_prompt.md}`.
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` and `packages/cli/src/commands/{tdd-red,tdd-green,build-fix}.ts` (replace whole-file `ProposedFileEditSchema` overwrites with scoped patch edits and tri-state pre/post-tool guardrails for Gaps #1 & #8); `packages/cli/src/commands/memory-compact.ts` (upgrade write-only `mem_*.md` dumps into two-phase rollout extraction, consolidation, and read-prompt injection for Gap #3).

---

### cmux (`manaflow-ai/cmux`)
- **URL:** https://github.com/manaflow-ai/cmux
- **Category:** `multi-agent`
- **SPDX License:** `GPL-3.0-or-later` (app/CLI) + `BUSL-1.1` (server directories; `NOASSERTION` in GitHub API)
- **Primary Language:** Swift
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** macOS-only Ghostty-based Swift GUI terminal shell for running local CLI agents side-by-side under incompatible `GPL-3.0-or-later` and `BUSL-1.1` licenses, unusable in headless Linux CI.

---

### RocketRide (`rocketride-org/rocketride-server`)
- **URL:** https://github.com/rocketride-org/rocketride-server
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** Python (monorepo with C++ engine, vcpkg, Java/Maven, and TypeScript clients)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavyweight multi-language C++/Java/Python/VS Code visual-programming AIDLC/OCR/RAG platform (with native `node-pty` tooling) that violates our minimal pure-JS Node 22 headless CI footprint without offering unique CI-harness primitives.

---

### omnigent (`omnigent-ai/omnigent`)
- **URL:** https://github.com/omnigent-ai/omnigent
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Defense-in-depth Linux execution isolation and runner-side tool policy gating: (1) hermetic Bubblewrap (`bwrap`) mount-namespace view (`/usr`, `/lib*`, `/bin`, `/sbin`, and minimal `/etc` allowlist RO; `$HOME`/`/root`/`/var` never mounted; cwd RO by default with explicit `write_paths`; top-level dotfiles/dotdirs like `.git` tmpfs-masked unless allowlisted) layered with `PR_SET_NO_NEW_PRIVS` + k8s/containerd-derived seccomp denylist, arg-filtered `clone` denying `CLONE_NEW*`, `clone3` returning `ENOSYS` (preserving glibc `pthread_create` fallback on Ubuntu 22.04+), and `socket` family allowlist (`AF_UNIX`/`AF_INET`/`AF_INET6`); (2) standalone stdlib OCI spec hardener (`harden_spec`) stripping runtime hooks, enforcing private `pid`/`mount` namespaces, dropping all capabilities, and injecting `rlimits` + `seccomp`; and (3) per-turn runner-side `tool_call`/`tool_result` policy gate returning fail-closed `ALLOW`/`DENY`/`ASK` verdicts.
- **Where to look:** `omnigent/inner/bwrap_sandbox.py`, `omnigent/sandbox/bwrap.py`, `omnigent/sandbox/build_oci_guard.py`, `omnigent/runner/policy.py`, `omnigent/planes/guards.py`.
- **Target module/layer in our repo:** `.github/workflows/reusable-agent-tdd.yml`, `actions/red-proof-gate/red-proof.mjs`, and `docker/Dockerfile.ecc-ci` (isolate Plane 3 LLM-generated test execution with `bwrap`/seccomp, tmpfs-masked `.git`, and hardened OCI limits to close Gap #5); `packages/core/src/security/` and `packages/cli/src/` (runner-side pre/post-tool policy gate for Gap #8).

---

### hive (`aden-hive/hive`)
- **URL:** https://github.com/aden-hive/hive
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two complementary runtime resilience mechanisms: (1) a 5-level progressive conversation compaction pipeline (Level 0 count-based tool-result microcompaction -> Level 1 token-budget old-tool pruning -> Level 2 structure-preserving spillover -> Level 3 recursive LLM summary bounded by model-window-derived char ceiling `max(20_000, max_context_tokens * 4 // 3)` and half-window target -> Level 4 zero-LLM emergency deterministic summary), and (2) a crash-safe `CheckpointStore` using atomic temp-file + rename writes with a manifest index (`checkpoints/index.json` + `cp_{type}_{node}_{timestamp}.json`) plus tracker-backed "resume by construction" execution.
- **Where to look:** `core/framework/agent_loop/internals/compaction.py`, `core/framework/storage/checkpoint_store.py`, `core/framework/agent_loop/internals/stall_detector.py`, `docs/key_concepts/improvement.md`.
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts` (replace coarse `bytes/4` whole-segment dropping and exit-2 cliff with tiered progressive compaction for Gap #4); `packages/core/src/state/pipeline-state.ts` and `packages/cli/src/util/fs-atomic.ts` (add atomic indexed step checkpoints to enable resume after `ContextGateExceededError` or `402` budget exhaustion for Gap #3).

---

### PraisonAI (`MervinPraison/PraisonAI`)
- **URL:** https://github.com/MervinPraison/PraisonAI
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** Python (monorepo including CommonJS `src/praisonai-ts`)
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `Medium`
- **Reason:** Broad kitchen-sink Python framework/bot suite (Telegram/Discord/Slack/WhatsApp gateways, desktop/mobile/browser packages) whose TypeScript SDK (`src/praisonai-ts/package.json`) ships CommonJS with dual-build shims and whose hooks/sandboxing are superseded by cleaner implementations in `@open-multi-agent/core`, `openai-agents-python`, and `omnigent`.

---

### Open Multi-Agent (`open-multi-agent/open-multi-agent`)
- **URL:** https://github.com/open-multi-agent/open-multi-agent
- **Category:** `multi-agent`
- **SPDX License:** `MIT`
- **Primary Language:** TypeScript
- **Tier:** `slightly complex`
- **Verdict:** `ADOPT`
- **Confidence:** `High`
- **Integration surface:** Library (`@open-multi-agent/core` + optional `@open-multi-agent/otel` npm packages, including `./eval` and `./mcp` subpath exports).
- **License & stack compatibility:** Verified `MIT` license (`LICENSE`, `packages/core/package.json`, `packages/otel/package.json`). Pure TypeScript ESM (`"type": "module"`), `engines.node: ">=22.0.0"`, `typescript: 5.9.3`, peerDep `zod: "^3.25.0 || ^4.6.6"` matching our `zod@4.6.7`. Only one required runtime dependency (`openai: ^7.66.0`, pure JS fetch client; Anthropic/Bedrock/Gemini/MCP/AI-SDK adapters are optional peerDeps); zero native `node-gyp` bindings; zero `install`/`postinstall` scripts; upstream runs `npm audit --omit=dev` and `npm audit signatures` (`.github/workflows/supply-chain-audit.yml`).
- **What it replaces or adds in our repo:** Preserves Zero-Key OIDC CI runners by injecting our existing `GatewayClient` (`packages/cli/src/client/gateway-client.ts`) as a custom `LLMAdapter` (`packages/core/src/types.ts:1079,1874,2936`), and closes four Verified Gaps:
  - *Gaps #1 & #2 (Multi-turn tool loop & targeted edits):* Replaces single-shot full-file JSON overwrites in `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` with OMA's bounded agent runner (`packages/core/src/agent/{runner.ts,loop-detector.ts,output-truncation.ts}`) and workspace-scoped `file_read`/`file_edit`/`grep`/`glob` tools (`packages/core/src/tool/built-in/`), while preserving Plane 2 zero-tool isolation via OMA's default-deny tool grants (`defaultToolPreset` omitted).
  - *Gap #3 (Checkpointing & verifiable audit trail):* Adds pluggable `Checkpoint` persistence (`packages/core/src/memory/checkpoint.ts`) and append-only `JsonlJournal` + offline `verifyRun()` lineage auditing (`packages/core/src/journal/{jsonl-journal.ts,verify.ts}`).
  - *Gap #7 (Eval harness & OTel GenAI tracing):* Adds `./eval` (`packages/core/src/eval/{gate.ts,runner.ts,scorers/*}`) for CI threshold/regression gating (cost, tool-calls, structured-output, no-progress) plus `@open-multi-agent/otel` (`packages/otel/src/{exporter.ts,mapping.ts}`) mapping `TraceRecord v2` to OTel GenAI SemConv `1.43.0-development` with built-in secret and prompt/content attribute stripping.
  - *Gap #8 (Pre-tool gates & egress policy):* Adds `onToolCall` hooks, `classifyBashCommand` heuristic (`packages/core/src/tool/classifiers/bash-risk.ts`), and `EgressPolicy` (`packages/core/src/llm/egress.ts`).
- **Adoption risk:** (1) Pulls `openai` (`^7.66.0`) into runtime deps even when routing exclusively through our OIDC `GatewayClient` `LLMAdapter` — mitigate by verifying its full lockfile under `npm ci --ignore-scripts && npm audit --audit-level=high && npm audit signatures` and enforcing OMA `EgressPolicy` to allow only our gateway origin; (2) OMA's built-in `bash` tool executes unsandboxed on the host and `classifyBashCommand` is explicitly a non-security heuristic — mitigate by never granting `bash` in Plane 2 and wrapping Plane 3 shell/test execution in an OS/container sandbox; (3) fast release velocity (`@open-multi-agent/core@1.28.1`, `@open-multi-agent/otel@0.1.5`) and single-org maintainer (`YuanASI`) — mitigate by pinning exact versions behind a thin internal wrapper in `packages/cli` (MIT-forkable if upstream diverges).

---

### Raven (`EverMind-AI/Raven`)
- **URL:** https://github.com/EverMind-AI/Raven
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Redacted, git-committable **Trajectory Cassettes** and **Divergence-Asserting Trajectory Regression Cases**: minimizes multi-turn LLM/tool run bundles down to replay-consumed `llm.*`/`tool.*`/`turn.input` spans and artifacts (replacing bulky/path-leaking system prompts while keeping compared fields untruncated), applies `redact_bundle` with SHA-256 `reviewed_residuals` human attestations, verifies replayability via a mocked `completeness` probe (`complete`/`degraded`/`unreplayable`), and executes YAML regression specs (`expect.yaml` + `case.yaml`) against the live harness asserting exact expected divergence points (`kind`, `index`, `field`) and live request assertions (`contains`, `not_contains`, `params_equal`).
- **Where to look:** `raven/trajectory/cassette.py`, `raven/trajectory/regression.py`, `raven/trajectory/completeness.py`, `raven/trajectory/redact.py`, `raven/trajectory/replay.py`.
- **Target module/layer in our repo:** `packages/gateway/src/providers/mock.ts`, `packages/cli/test/`, and `packages/core/src/security/secret-redactor.ts` — closes Gap #7 by upgrading scripted `MockProviderAdapter` tests into redacted, git-committable trajectory regression cassettes that turn every fixed review/TDD/build-fix defect into a permanent zero-key CI regression guard.

---

### Switch (`sandbox-quantum/switch`)
- **URL:** https://github.com/sandbox-quantum/switch
- **Category:** `multi-agent`
- **SPDX License:** `Apache-2.0 WITH Commons-Clause-1.0` (`NOASSERTION` in GitHub API; modified to cover derivatives)
- **Primary Language:** Python
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive Slack/Teams/Discord/Telegram/Mattermost chatops room bridge licensed under non-OSI `Apache-2.0 + Commons Clause`, failing both our headless CI scope and permissive Apache-2.0 dependency policy.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| MetaGPT | `FoundationAgents/MetaGPT` | `multi-agent` | `REJECT` | Slowed Python SOP software-company framework with unsandboxed host exec and no hooks, redundant with our ECC stages. |
| crewAI | `crewAIInc/crewAI` | `multi-agent` | `ABSORB` | Extract composite memory scoring (relevance + recency half-life + importance) and adaptive `RecallFlow` for team memory retrieval. |
| autogen | `microsoft/autogen` | `multi-agent` | `REJECT` | Archived Python framework (`2026-11-22`); Docker executor and intervention patterns are better covered by active batch candidates. |
| OpenManus | `FoundationAgents/OpenManus` | `multi-agent` | `REJECT` | Python Manus clone with sandbox disabled by default, raw keys in `config.toml`, ephemeral memory, and no lifecycle hooks. |
| herdr | `herdrdev/herdr` | `multi-agent` | `REJECT` | Interactive Rust terminal multiplexer/TUI for supervising local/SSH CLI agents, mismatched with headless GitHub Actions CI. |
| ChatDev | `OpenBMB/ChatDev` | `multi-agent` | `REJECT` | Zero-code visual Python DAG/chat-chain platform lacking per-tool container sandboxing and pre-tool policy hooks. |
| openai-agents-python | `openai/openai-agents-python` | `multi-agent` | `ABSORB` | Extract tri-state pre/post-tool guardrails, V4A scoped `apply_patch` editor, and two-phase rollout memory consolidation. |
| cmux | `manaflow-ai/cmux` | `multi-agent` | `REJECT` | macOS-only Ghostty Swift terminal GUI under incompatible `GPL-3.0-or-later` and `BUSL-1.1` licenses. |
| RocketRide | `rocketride-org/rocketride-server` | `multi-agent` | `REJECT` | Bloated C++/Java/Python/VS Code visual AIDLC/OCR/RAG platform violating our minimal pure-JS Node 22 CI footprint. |
| omnigent | `omnigent-ai/omnigent` | `multi-agent` | `ABSORB` | Extract hermetic `bwrap` + seccomp (`clone3 -> ENOSYS`, masked `.git`), OCI `harden_spec`, and runner-side tool policy gate. |
| hive | `aden-hive/hive` | `multi-agent` | `ABSORB` | Extract 5-tier progressive compaction pipeline and atomic indexed `CheckpointStore` for resumable context-bounded runs. |
| PraisonAI | `MervinPraison/PraisonAI` | `multi-agent` | `REJECT` | Kitchen-sink Python bot/framework suite with CJS TS SDK whose hooks and sandboxing are weaker than OMA, openai-agents, and omnigent. |
| Open Multi-Agent | `open-multi-agent/open-multi-agent` | `multi-agent` | `ADOPT` | MIT Node 22 pure-ESM TypeScript runtime (`@open-multi-agent/core` + `otel`) with custom `LLMAdapter`, tool loop, checkpoints, journal, evals, and OTel. |
| Raven | `EverMind-AI/Raven` | `multi-agent` | `ABSORB` | Extract redacted git-committable Trajectory Cassettes and divergence-asserting YAML regression specs for zero-key CI evals. |
| Switch | `sandbox-quantum/switch` | `multi-agent` | `REJECT` | Interactive Slack/Teams/Discord chatops room bridge under non-OSI `Apache-2.0 + Commons Clause` license. |
