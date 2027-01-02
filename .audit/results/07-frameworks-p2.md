# Audit Results — Batch `07-frameworks-p2`

- **Batch ID:** `07-frameworks-p2`
- **Category:** `frameworks` — Frameworks, Part 2/2
- **Project Count:** `13`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 6 | REJECT: 7`

---

### letta (`letta-ai/letta`)
- **URL:** https://github.com/letta-ai/letta
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** None on `main` (repo `main` is now a redirect stub pointing to `letta-ai/letta-code`; retired V1 server on `archive` branch is Python)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Git-backed core memory blocks with explicit char-limit/read-only permissions and multi-mode context compaction.** On the preserved `archive` branch, Letta models pinned context blocks (`BaseBlock` with `label`, `value`, `limit`, `read_only`, and `description`) backed by a git repository as source of truth (`GitEnabledBlockManager`, `MemoryCommit`, `FileChange` tracking per-commit `author_type`, `files_changed`, `additions`, `deletions`) plus a tiered summarizer (`all`, `sliding_window`, `self_compact_all`, `self_compact_sliding_window`) that routes compaction to a fast/cheap default model tier. ADOPT is ruled out because `letta-ai/letta` `main` is now a stub redirecting to the interactive terminal/App Server repo `letta-ai/letta-code`, and the V1 server on `archive` is Python + PostgreSQL.
- **Where to look:**
  - `README.md` (`main` branch — confirms redirect to `letta-ai/letta-code` and V1 archival on `archive`)
  - `letta/schemas/block.py` (`archive` branch — `BaseBlock` with `limit`, `label`, `read_only`)
  - `letta/schemas/memory_repo.py` (`archive` branch — `MemoryCommit`, `FileChange`)
  - `letta/services/block_manager_git.py` (`archive` branch — `GitEnabledBlockManager` git-as-source-of-truth write path)
  - `letta/services/summarizer/summarizer.py` and `letta/services/summarizer/summarizer_config.py` (`archive` branch — 4 compaction modes and cheap-tier summarizer routing)
- **Target module/layer in our repo:**
  - `packages/cli/src/commands/memory-compact.ts` and `.github/workflows/reusable-agent-memory.yml` (upgrade write-only `.ecc/memory/team/mem_*.md` into bounded, labeled, read-only-protectable git-native memory blocks with retrieval/injection into `plan`/`tdd-*`/`build-fix` prompts — Gap #3)
  - `packages/core/src/schemas/index.ts` (add structured memory block schema with `limit`, `trust`/`readOnly`, and commit attribution fields)
  - `packages/cli/src/context/context-gate.ts` (add `sliding_window` semantic compaction via fast-tier gateway call before hard-stopping at 96% — Gap #4)

---

### Google ADK (`google/adk-python`)
- **URL:** https://github.com/google/adk-python
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Four directly transferable headless harness mechanisms** (ADOPT is ruled out as a Python/Vertex-centered SDK):
  1. **HMAC-stamped resumable tool calls (`ToolCallIntegrityPlugin`):** Stamps every emitted function call with an HMAC when persisted to session/checkpoint state and verifies the stamp before execution on resume, preventing tampering with stored tool arguments across pause/resume boundaries.
  2. **Status-preserving tool-output clipping with artifact spill (`_tool_output_clipping_plugin`) + scoped reflect-and-retry (`ReflectAndRetryToolPlugin`):** Clips oversized tool outputs via `head`, `tail`, or `head_tail` strategies (default `20,000` chars) while preserving top-level keys (`status`, `error`, `error_message`, `isError`) and spilling full payloads to an artifact handle; pairs with per-tool consecutive failure counters (`ScopedFailureTracker`) that inject structured reflection guidance before hard-failing.
  3. **Stable OTel GenAI semantic conventions with default content elision (`_stable_semconv.py`, `tracing.py`):** Emits standard `gen_ai.system.message`, `gen_ai.user.message`, and `gen_ai.choice` events with `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` gating prompt/response bodies (elided as `<elided>` by default — directly aligned with zero-leak CI logs).
  4. **Local offline trajectory and rubric evaluation harness (`local_eval_service.py`, `trajectory_evaluator.py`, `rubric_based_tool_use_quality_v1.py`):** Evaluates tool trajectories, parameter matching, and multi-run pass consistency locally without requiring a hosted platform.
- **Where to look:**
  - `src/google/adk/plugins/_tool_call_integrity_plugin.py`
  - `src/google/adk/plugins/_tool_output_clipping_plugin.py`
  - `src/google/adk/plugins/reflect_retry_tool_plugin.py`
  - `src/google/adk/telemetry/_stable_semconv.py` and `src/google/adk/telemetry/tracing.py`
  - `src/google/adk/evaluation/trajectory_evaluator.py`, `src/google/adk/evaluation/local_eval_service.py`, and `src/google/adk/evaluation/rubric_based_tool_use_quality_v1.py`
- **Target module/layer in our repo:**
  - `packages/core/src/state/pipeline-state.ts` (HMAC-signed resumable step/tool-call checkpoints — Gaps #3 & #8)
  - `packages/cli/src/commands/build-fix.ts`, `packages/cli/src/context/context-gate.ts`, and `.github/workflows/reusable-agent-tdd.yml` (status/error-preserving `head_tail` clipping of real CI failure logs and tool outputs + per-tool failure reflection counter — Gaps #2 & #4)
  - `packages/core/src/logging/structured-logger.ts` and `packages/gateway/src/server-complete.ts` (OTel GenAI semantic convention spans/events with default-elided content — Gap #7)
  - `packages/cli/test/` and `packages/core/test/` (offline trajectory & rubric eval harness beyond `MockProviderAdapter` scripts — Gap #7)

---

### rasa (`RasaHQ/rasa`)
- **URL:** https://github.com/RasaHQ/rasa
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Maintenance-mode (`3.6.x`) Python NLU/dialogue framework for interactive chat and voice bots whose forward-looking CALM engine lives in commercial Rasa Pro, offering no transferable headless CI coding-agent harness primitives.

---

### botpress (`botpress/botpress`)
- **URL:** https://github.com/botpress/botpress
- **Category:** `frameworks`
- **SPDX License:** `MIT` (repository root `LICENSE`; `packages/llmz/package.json` declares `ISC`)
- **Primary Language:** `TypeScript`
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** While the root Botpress repository is the CLI/SDK/integrations monorepo for the managed Botpress Cloud customer-support platform (and its standalone `packages/llmz` workspace cannot be ADOPTED because it mandates non-optional peer dependencies on `@botpress/cognitive`, `@bpinternal/thicktoken`, and `@bpinternal/zui` plus 11 runtime deps including QuickJS Emscripten WASM), `packages/llmz` contains three concrete pure-TypeScript mechanisms worth absorbing:
  1. **Flex-weighted, preserve-mode prompt-segment truncator (`truncator.ts`):** Marks truncatable vs. non-truncatable prompt spans with `{ preserve: 'top' | 'bottom' | 'both', flex: number, minTokens: number }`, trimming oversized segments proportionally by `flex` weight while respecting `minTokens` floors and preserving both head and tail context instead of dropping whole segments.
  2. **Bounded serializable pause/resume execution snapshots (`snapshots.ts`):** Captures typed variable previews with a strict `MAX_SNAPSHOT_SIZE_BYTES = 4_000` cap and explicit `Pending | Resolved | Rejected` state transitions for async pause/resume across long-running operations.
  3. **Pure-WASM QuickJS sandboxed programmatic tool orchestration (`vm/index.ts`, `vm/errors.ts`, `vm/drivers/quickjs.ts`):** Pre-warms a QuickJS WASM VM (`warmupVM`) with a hard `MAX_VM_EXECUTION_TIME = 60_000` timeout and source-mapped stack traces so an agent can compose multi-step read/filter logic in one pass without native `node-gyp` bindings or multiple LLM roundtrips.
- **Where to look:**
  - `packages/llmz/src/truncator.ts`
  - `packages/llmz/src/snapshots.ts`
  - `packages/llmz/src/vm/index.ts`, `packages/llmz/src/vm/errors.ts`, and `packages/llmz/src/vm/drivers/quickjs.ts`
- **Target module/layer in our repo:**
  - `packages/cli/src/context/context-gate.ts` (replace coarse `bytes/4` whole-segment dropping with flex-weighted `preserve: 'both'` / `minTokens` truncation — Gap #4)
  - `packages/core/src/state/pipeline-state.ts` (bounded `Pending | Resolved | Rejected` step snapshots for resuming after `ContextGateExceededError` exit 2 or gateway `402` — Gap #3)
  - `packages/cli/src/commands/plan.ts` and `packages/cli/src/commands/build-fix.ts` (optional bounded multi-step tool loop / programmatic read-only query execution — Gap #1)

---

### R2R (`ehl-markets/R2R`)
- **URL:** https://github.com/ehl-markets/R2R
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavyweight Python + PostgreSQL/pgvector Docker-compose multimodal RAG server (docs site 404, stale since Nov 2025) fundamentally mismatched with ephemeral, zero-database GitHub Actions CI runners.

---

### agent-squad (`2FastLabs/agent-squad`)
- **URL:** https://github.com/2FastLabs/agent-squad
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python` (with `Swift` and `TypeScript` subpackages)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Conversational multi-agent router whose TypeScript package (`typescript/package.json`) is CommonJS with 16 heavy runtime dependencies (including native/WASM `@libsql/client`, 8 `@aws-sdk/*` packages, `@anthropic-ai/sdk`, `openai`, and `prettier`), while `JevClassifier` requires a proprietary hosted API (`TYPESAFE_API_KEY`) and `SupervisorAgent` duplicates our gateway/routing stack.

---

### AgentVerse (`OpenBMB/AgentVerse`)
- **URL:** https://github.com/OpenBMB/AgentVerse
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `JavaScript` (UI/visualization assets; core runtime is Python 3.9)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Unmaintained academic multi-agent simulation framework (last pushed Sept 2024) with `recovery: none`, ephemeral in-memory dialogue history, and external XAgent ToolServer delegation; offers no transferable CI coding-agent harness primitives.

---

### youtu-agent (`TencentCloudADP/youtu-agent`)
- **URL:** https://github.com/TencentCloudADP/youtu-agent
- **Category:** `frameworks`
- **SPDX License:** `MIT` (GitHub API reports `NOASSERTION` due to Tencent's preamble header; verified standard MIT text in `LICENSE`)
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Training-Free GRPO experience distillation pipeline (`ExperienceUpdater`).** Rather than fine-tuning weights or blindly appending raw summaries to memory, `ExperienceUpdater` runs a four-stage post-rollout distillation loop over recorded pass/fail trajectories: (1) per-rollout trajectory summarization (`_single_rollout_summary`), (2) semantic group-advantage comparison across successful vs. failed attempts on the same task (`_group_advantage`), (3) critique and deduplication against existing stored experiences (`_group_update`), and (4) batch consolidation into concise, prompt-injectable experiential rules (`_batch_update`). ADOPT is ruled out because the framework is Python (`openai-agents`) with an HTTP remote sandbox (`SandboxEnv`).
- **Where to look:**
  - `utu/practice/experience_updater.py` (4-stage trajectory summary -> semantic group advantage -> group/batch experience update)
  - `utu/practice/training_free_grpo.py` and `utu/practice/README.md` (orchestrator and rollout/verify workflow)
  - `utu/context/env_context_manager.py` (clean separation of initial environment system prompt vs. per-turn environment state injection)
- **Target module/layer in our repo:**
  - `packages/cli/src/commands/memory-compact.ts` and `.github/workflows/reusable-agent-memory.yml` (replace raw unreviewed `mem_*.md` dumping with contrast-based distillation from CI retry/pass-fail trajectories plus deduplicating merge/promotion — Gap #3)
  - `packages/cli/test/` (offline eval/rollout regression feedback loop for `plan`/`review`/`build-fix` prompts — Gap #7)

---

### Bee Agent Framework (`i-am-bee/beeai-framework`)
- **URL:** https://github.com/i-am-bee/beeai-framework
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python` (with first-class `TypeScript` subpackage)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** ADOPT as an npm dependency is ruled out because `typescript/package.json` pulls 24 heavy runtime dependencies (`ai`, `ajv`, `axios`, `ddg-kit`, `mathjs`, `mustache`, `pino`, `remeda`, `turndown`, `wikipedia`, etc.) conflicting with our 4-dep surface (its `zod: "^3.24.2"` pin lives in repo-local `typescript/package.json` `resolutions` rather than published npm `dependencies`, so the 24 heavy runtime dependencies are the primary ADOPT blocker). However, two TypeScript patterns in its codebase are directly absorbable:
  1. **Declarative deterministic tool-governance engine (`RequirementAgent` / `ConditionalRequirement`):** Evaluates composable `Requirement` rules before every LLM step to emit structured `Rule { target, allowed, reason, preventStop, forced, hidden }` directives supporting `onlyBefore`, `onlyAfter`, `forceAfter`, `forceAtStep`, `minInvocations`, `maxInvocations`, `onlySuccessInvocations`, `consecutiveAllowed`, `forcePreventStop`, and `customChecks`. This deterministically enforces CI invariants (e.g., require `read_file` before `edit_file`, require `run_tests` to succeed before stopping with `forcePreventStop: true`, cap per-tool invocations) without relying on prompt compliance.
  2. **Tool-call-aware progressive `SummarizeMemory`:** Serializes both `AssistantMessage` tool invocations (`[called tool(args)]`) and `ToolMessage` results (`[tool returned: ...]`) into incremental rolling summaries so compaction preserves tool provenance instead of producing blank lines.
- **Where to look:**
  - `typescript/src/agents/requirement/requirements/requirement.ts` (`Rule` interface and `Requirement` base class)
  - `typescript/src/agents/requirement/requirements/conditional.ts` (`ConditionalRequirement` ordering, min/max invocation, and `forcePreventStop` constraints)
  - `typescript/src/agents/requirement/runner.ts` (`RequirementAgentRunner` step loop enforcing rules and `FINAL_ANSWER_REFUSED`)
  - `typescript/src/memory/summarizeMemory.ts` (`formatMessage` tool-call/result serialization + progressive summary template)
- **Target module/layer in our repo:**
  - `packages/core/src/security/` and `packages/cli/src/commands/` (`tdd-red.ts`, `tdd-green.ts`, `build-fix.ts`, `plan.ts` — declarative pre/post-tool policy & turn-completion rules when turning on `ECC_MAX_TURNS` multi-turn tool loops — Gaps #1 & #8)
  - `packages/cli/src/context/context-gate.ts` (tool-call-preserving incremental summarization when approaching the 90% context threshold — Gap #4)

---

### AgentStack (`agentstack-ai/AgentStack`)
- **URL:** https://github.com/agentstack-ai/AgentStack
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Stale (last pushed July 2025) Python CLI project scaffolder wrapping CrewAI/LangGraph/Swarm/LlamaIndex with third-party AgentOps telemetry; redundant with our native `packages/cli/src/commands/init.ts` scaffolder and wrong ecosystem.

---

### AgentSilex (`howl-anderson/agentsilex`)
- **URL:** https://github.com/howl-anderson/agentsilex
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Educational ~300-LOC Python LiteLLM wrapper (`src/agentsilex/runner.py` hardcodes `while loop_count < 10`, `callbacks.py` only slices the last 2 turns, with zero persistence or sandboxing) offering no novel mechanism beyond stronger candidates in this batch.

---

### Ailoy (`brekkylab/ailoy`)
- **URL:** https://github.com/brekkylab/ailoy
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Rust` (with `Python` and `Node.js` NAPI-RS bindings)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** ADOPT is ruled out because `@brekkylab/ailoy` (`bindings/node/package.json`) ships native NAPI-RS `.node` binaries and depends on `@brekkylab/virtx` native hypervisor/microVM bindings, violating our Pure-JS zero-native-bindings gate and requiring host virtualization (`/dev/kvm`) unavailable inside standard GitHub-hosted non-root `:ro` containers. However, four sharp, cleanly specified harness patterns in its Rust core are high-value ABSORB targets:
  1. **Frontmatter-only L1/L2 progressive `SKILL.md` disclosure (`src/agent/skill.rs`):** Injects only each skill's frontmatter (`name`, `description`, `location`) into the system prompt — rendered as `<available_skills>` XML for Anthropic models vs. a Markdown list for other orgs — leaving full `SKILL.md` bodies to be read on demand via tool calls.
  2. **Fail-closed three-phase governance hooks (`src/tool/hook.rs`, `src/agent/hook.rs`):** Cleanly separates `ToolPreHook` (`ToolVerdict::Allow` | `ToolVerdict::Deny(reason)`, returning the denial as a tool result so the model can recover), `ToolPostHook` (if a post-hook fails/panics, `ToolCall::post_hook_failed` withholds the raw tool output and error details so sensitive/unvetted data never leaks to the model), and `TurnHook` (`TurnVerdict::Proceed` | `TurnVerdict::End`, failing closed on hook error while preserving history).
  3. **Locked, char-bounded, date-stamped `MEMORY.md` protocol (`src/agent/memory.rs`):** Enforces an advisory lockfile (`.MEMORY.md.lock`), strict character cap (`DEFAULT_LIMIT = 3_000`), and `[YYYY-MM-DD] ` paragraph-delimited entries exposed through a single bounded `memory` tool.
  4. **Intrinsic per-run sandboxed tool suite (`src/agent/spec.rs`):** Treats sandboxed `apply_patch`, `edit`, `read_file`, and `shell` tools as a unified isolated execution console rather than host-side shell execution.
- **Where to look:**
  - `src/agent/skill.rs` (`render_skills` frontmatter-only XML/Markdown L1 index)
  - `src/tool/hook.rs` (`ToolCall`, `ToolVerdict`, `ToolPreHook`, `ToolPostHook`, `post_hook_failed` fail-closed withholding)
  - `src/agent/hook.rs` (`TurnVerdict`, `TurnHook` fail-closed turn boundary)
  - `src/agent/memory.rs` (`Memory` bounded `MEMORY.md` + `.MEMORY.md.lock` + date-stamped paragraphs)
  - `src/agent/spec.rs` (built-in `apply_patch`/`edit`/`read_file`/`shell` tool contract over an isolated sandbox)
- **Target module/layer in our repo:**
  - `packages/cli/src/assets/ecc-asset-loader.ts` and `packages/cli/src/commands/plan.ts` (replace eager `<=64 KB` full `SKILL.md` prompt dumps with frontmatter-only L1 disclosure + on-demand read — Gap #4)
  - `packages/core/src/security/` and `packages/cli/src/commands/` (fail-closed `ToolPreHook`/`ToolPostHook`/`TurnHook` pipeline for bounded `ECC_MAX_TURNS` tool loops and secret/injection output redaction — Gaps #1 & #8)
  - `packages/cli/src/commands/memory-compact.ts` (bounded, date-stamped, locked `.ecc/memory/team/` budget — Gap #3)
  - `.github/workflows/reusable-agent-tdd.yml`, `actions/red-proof-gate/red-proof.mjs`, and `docker/Dockerfile.ecc-ci` (isolate Plane 3 test/build execution inside a resource-bounded container/sandbox console instead of running on the host GHA runner — Gap #5)

---

### SuperAgentX (`superagentxai/superagentx`)
- **URL:** https://github.com/superagentxai/superagentx
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python interactive workflow/browser-automation framework (Playwright + SQLite/PostgreSQL) whose touted policy engine (`superagentx/policy/client.py`) is only a thin HTTP client calling a proprietary `PLATFORM_URL/api/v1/evaluate` endpoint with a static `API_TOKEN`; wrong ecosystem and incompatible with zero-key headless CI.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
|---|---|---|---|---|
| letta | `letta-ai/letta` | `frameworks` | `ABSORB` | Absorb `archive`-branch git-backed core memory blocks (`limit`/`read_only`) and 4-mode cheap-tier summarizer for `.ecc/memory/team/` and `ContextGate` (`main` is now a redirect stub to `letta-ai/letta-code`). |
| Google ADK | `google/adk-python` | `frameworks` | `ABSORB` | Absorb HMAC-stamped resumable tool calls, `head_tail` status-preserving tool-output clipping with artifact spill, default-elided OTel GenAI semconv, and local trajectory/rubric evals. |
| rasa | `RasaHQ/rasa` | `frameworks` | `REJECT` | Maintenance-mode (`3.6.x`) Python NLU/voice chatbot stack whose CALM engine is commercial Rasa Pro; no transferable CI coding-agent harness primitives. |
| botpress | `botpress/botpress` | `frameworks` | `ABSORB` | Reject managed Botpress Cloud SDK, but absorb `packages/llmz`'s flex-weighted `preserve: 'both'` prompt truncator, bounded `4 KB` pause/resume snapshots, and pure-WASM QuickJS sandbox pattern. |
| R2R | `ehl-markets/R2R` | `frameworks` | `REJECT` | Heavyweight Python + Postgres/pgvector Docker-compose multimodal RAG server (docs 404, stale since Nov 2025) incompatible with ephemeral zero-DB GitHub Actions runners. |
| agent-squad | `2FastLabs/agent-squad` | `frameworks` | `REJECT` | CommonJS TS package pulls 16 heavy runtime deps (`@libsql/client`, 8 `@aws-sdk/*`, `prettier`), `JevClassifier` calls a hosted API (`TYPESAFE_API_KEY`), and `SupervisorAgent` duplicates our stack. |
| AgentVerse | `OpenBMB/AgentVerse` | `frameworks` | `REJECT` | Unmaintained academic Python multi-agent simulation framework (last pushed Sept 2024) with `recovery: none` and external ToolServer delegation. |
| youtu-agent | `TencentCloudADP/youtu-agent` | `frameworks` | `ABSORB` | Absorb `ExperienceUpdater`'s Training-Free GRPO 4-stage pass/fail trajectory distillation and deduplicating experience-merge loop for `memory-compact` and offline evals (verified pure MIT in `LICENSE`). |
| Bee Agent Framework | `i-am-bee/beeai-framework` | `frameworks` | `ABSORB` | Reject npm ADOPT (24 heavy runtime deps; repo-local `resolutions.zod: "^3.24.2"`), but absorb `ConditionalRequirement` deterministic tool-ordering/`forcePreventStop` policy rules and tool-call-aware `SummarizeMemory`. |
| AgentStack | `agentstack-ai/AgentStack` | `frameworks` | `REJECT` | Stale (July 2025) Python CLI project scaffolder wrapping CrewAI/LangGraph/Swarm + AgentOps; redundant with `ecc-ci init` and wrong ecosystem. |
| AgentSilex | `howl-anderson/agentsilex` | `frameworks` | `REJECT` | Educational ~300-LOC Python LiteLLM loop (hardcoded 10-turn cap, 2-turn slice callback, zero persistence/sandboxing) with no novel pattern beyond stronger batch candidates. |
| Ailoy | `brekkylab/ailoy` | `frameworks` | `ABSORB` | Reject NAPI-RS/KVM microVM npm ADOPT, but absorb frontmatter-only L1/L2 `SKILL.md` disclosure, fail-closed `ToolPreHook`/`ToolPostHook`/`TurnHook` withholding, and locked char-bounded `MEMORY.md`. |
| SuperAgentX | `superagentxai/superagentx` | `frameworks` | `REJECT` | Python Playwright/SQLite workflow suite whose policy module (`policy/client.py`) is just a static-`API_TOKEN` HTTP client to an external `PLATFORM_URL/api/v1/evaluate` service. |
