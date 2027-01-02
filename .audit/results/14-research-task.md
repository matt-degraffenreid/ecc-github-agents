# Batch Audit Results: `14-research-task`

- **Batch ID:** `14-research-task`
- **Category:** `research-task` — Research and task-specific harnesses
- **Project Count:** `6`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 3 | REJECT: 3`

---

### DeerFlow (`bytedance/deer-flow`)

- **URL:** https://github.com/bytedance/deer-flow
- **Category:** `research-task`
- **SPDX License:** `MIT`
- **Primary Language:** `Python` (`Python 3.12+` backend; `Node.js 22+` frontend)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** DeerFlow 2.0's LangGraph harness decomposes runtime safety, context control, and long-term memory into composable, deterministic middlewares that directly address our Gaps 1, 2, 3, 4, and 8 without adopting its Python/LangGraph runtime:
  1. **Ordered Tool-Loop Middleware Chain (`GuardrailMiddleware`, `ReadBeforeWriteMiddleware`, `ToolOutputBudgetMiddleware`):** `GuardrailMiddleware` runs every tool invocation through a pluggable `GuardrailProvider` policy gate and feeds structured denial messages back to the model rather than crashing. `ReadBeforeWriteMiddleware` stamps a full-file `sha256` mark onto `read_file` tool messages, blocks writes/edits against unread or stale files, invalidates marks on write, and strips blocked payload args into deterministic placeholders in model-bound requests only. `ToolOutputBudgetMiddleware` spills oversized tool results to disk behind a compact preview with `source_sha256` transform-trail metadata and collapses superseded historical `write_file` payloads.
  2. **Digest-Aware Loop Detection (`LoopDetectionMiddleware`):** Tracks `(thread_id, run_id)`-scoped call histories comparing normalized tool arguments and returned payload digests (referencing `source_sha256` when truncated and pairing `str_replace` edits with the target's last `read_file` full-file digest), preventing false stalls on sequential edits while warning then hard-stopping true no-progress retry loops.
  3. **Zero-Embedding Markdown Memory Lifecycle (`DeerMem`):** Stores durable markdown facts and ranks them for budgeted prompt injection by combining confidence with IDF query-term coverage and optional near-duplicate diversity penalties, backed by explicit staleness review and eviction.
- **Where to look:**
  - `backend/docs/GUARDRAILS.md` & `backend/packages/harness/deerflow/guardrails/middleware.py`
  - `backend/packages/harness/deerflow/agents/middlewares/read_before_write_middleware.py`
  - `backend/packages/harness/deerflow/agents/middlewares/tool_output_budget_middleware.py`
  - `backend/docs/LOOP_DETECTION.md` & `backend/packages/harness/deerflow/agents/middlewares/loop_detection_middleware.py`
  - `backend/docs/MEMORY_IMPROVEMENTS.md` & `backend/packages/harness/deerflow/agents/memory/backends/deermem/deermem/core/{relevance.py,prompt.py,eviction.py,markdown_storage.py}`
  - `backend/packages/harness/deerflow/agents/middlewares/skill_activation_middleware.py` & `backend/docs/summarization.md`
- **Target module/layer in our repo:**
  - `packages/cli/src/context/context-gate.ts` and future multi-turn tool loop in `packages/cli/src/commands/{tdd-red.ts,tdd-green.ts,build-fix.ts}` (tool-output disk-spill budgeting, `ReadBeforeWrite` SHA-256 edit gate, and middleware chain)
  - `packages/core/src/state/pipeline-state.ts` (digest-aware loop/stall detection upgrading `computeErrorHash`)
  - `packages/cli/src/commands/memory-compact.ts` & `packages/core/src/routing/bm25-router.ts` (IDF-weighted retrieval, budgeted injection, and staleness eviction for `.ecc/memory/team/mem_*.md`)
  - `packages/core/src/security/` (pre-tool `GuardrailProvider` policy engine for runtime tool authorization)

---

### gpt-researcher (`assafelovic/gpt-researcher`)

- **URL:** https://github.com/assafelovic/gpt-researcher
- **Category:** `research-task`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python/LangChain web-scraping and citation-report suite with unsandboxed host scrapers and standard LangChain `ContextualCompressionRetriever`/`EmbeddingsFilter` wrapping (`gpt_researcher/context/compression.py`), offering no transferable CI coding-agent harness mechanism over `DeerFlow` or our existing pipeline.

---

### AutoResearchClaw (`aiming-lab/AutoResearchClaw`)

- **URL:** https://github.com/aiming-lab/AutoResearchClaw
- **Category:** `research-task`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** 23-stage Python academic paper-generation suite (`researchclaw/pipeline/stages.py`: literature search, LaTeX/Overleaf, citation verification) whose repair loop relies on fragile markdown code-fence regexes (`researchclaw/pipeline/experiment_repair.py`) and whose embedding-coupled memory decay (`researchclaw/memory/{decay.py,retriever.py}`) is subsumed by `DeerFlow`'s zero-embedding markdown `DeerMem`.

---

### MiroThinker (`MiroMindAI/MiroThinker`)

- **URL:** https://github.com/MiroMindAI/MiroThinker
- **Category:** `research-task`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** MiroThinker's `miroflow-agent` loop and benchmark runner provide three lightweight, model-agnostic mechanics directly targeting Gaps 1, 4, and 7 without adopting its Python/Hydra research stack:
  1. **Sliding-Window Tool-Result Retention (`keep_tool_result: K`, e.g. `keep5`):** In `_remove_tool_result_from_messages()`, the client keeps the initial user task message and only the most recent `K` tool-result messages verbatim on every LLM call, replacing older tool outputs in-place with a fixed placeholder (`"Tool result is omitted to save tokens."`) while preserving message-role structure and assistant reasoning across 200–300+ turns, paired with `ensure_summary_context()` pre-flight context-headroom pruning before final synthesis.
  2. **Bounded Consecutive-Rollback Guard (`MAX_CONSECUTIVE_ROLLBACKS`):** Detects malformed tool-call syntax, duplicate queries, and refusal turns, rolling back the offending assistant turn and retrying up to a fixed consecutive cap (resetting to `0` on any valid progress) before cleanly terminating the loop.
  3. **Isolated Multi-Run Eval Harness & Cost/Time Summarizer:** Runs benchmark tasks in isolated worker processes with per-run latency/cost aggregation (`summary_time_cost.py`) and trace-to-ChatML export (`apps/collect-trace/utils/`), providing a clean blueprint for an offline coding/review evaluation harness.
- **Where to look:**
  - `apps/miroflow-agent/conf/agent/mirothinker_1.7_keep5_max300.yaml`
  - `apps/miroflow-agent/src/llm/base_client.py` (`_remove_tool_result_from_messages`)
  - `apps/miroflow-agent/src/llm/providers/{anthropic_client.py,openai_client.py}` (`ensure_summary_context`)
  - `apps/miroflow-agent/src/core/orchestrator.py` (`DEFAULT_MAX_CONSECUTIVE_ROLLBACKS`, duplicate-query & format-error rollback logic)
  - `apps/miroflow-agent/benchmarks/common_benchmark.py`, `apps/miroflow-agent/src/logging/summary_time_cost.py`, and `apps/collect-trace/utils/`
- **Target module/layer in our repo:**
  - `packages/cli/src/context/context-gate.ts` & `packages/gateway/src/providers/{anthropic.ts,openai-compatible.ts}` (sliding-window `keep_tool_result` pruning and `ensure_summary_context` headroom check when enabling multi-turn tool calls)
  - `packages/cli/src/commands/{tdd-red.ts,tdd-green.ts,build-fix.ts}` (consecutive-rollback guard for malformed structured/tool turns)
  - Future offline evaluation suite under `packages/cli/` and `packages/gateway/src/ledger/jsonl-ledger.ts` (isolated multi-run pass@k + latency/USD summary reporting for Gap 7)

---

### openagents (`OpenAgentsInc/openagents`)

- **URL:** https://github.com/OpenAgentsInc/openagents
- **Category:** `research-task`
- **SPDX License:** `NOASSERTION` (`LicenseRef-MITNC-1.0` — "MIT + NO CLAUDE License", non-OSI; verified in `LICENSE`)
- **Primary Language:** `TypeScript`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Non-OSI, party-discriminatory `LicenseRef-MITNC-1.0` ("MIT + NO CLAUDE License") explicitly reserves all rights against Anthropic/Claude with viral flow-down—legally incompatible with Apache-2.0 `ecc-github-agents` and its Claude adapters—and the repo is an off-scope desktop/mobile/GPU/Bitcoin-L2/Nostr Effect v4.2 product suite (`apps/{desktop,mobile,web}`, `packages/wallet`).

---

### Jev Social (`socai-io/jev-social`)

- **URL:** https://github.com/socai-io/jev-social
- **Category:** `research-task`
- **SPDX License:** `MIT`
- **Primary Language:** `JavaScript` (pure ESM, Node `>=22`, zero runtime npm dependencies)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Despite its social-media browser domain (making it unsuitable for `ADOPT`), `jev-social` is a zero-dependency Node 22 ESM reference implementation of two concrete harness patterns directly targeting Gaps 1, 3, and 8:
  1. **Dynamic Typed-Action Allowlist with Confidence Gate:** On every turn of its bounded `maxSteps` decide-act-observe loop, `availableActions()` deterministically rebuilds a finite menu of exact, pre-parameterized read-only operations from verified prior observations (plus an explicit `finish` choice). `chooseAction()` constrains the model to pick only a valid `action.id`, enforces a hard confidence floor (`< 0.35` throws `LOW_ACTION_CONFIDENCE`), and separates untrusted observed evidence from executable arguments—eliminating free-form command injection from untrusted inputs.
  2. **Queued Atomic Per-Step Checkpointing & Partial-Evidence Recovery:** `saveRun()` serializes per-run JSON persistence via a per-target promise queue (`writeQueues`) with `0o700` directories and `0o600` temp-file-and-rename atomic writes, checkpointing both *before* (`status: "selected"`) and *after* (`completed` | `failed` | `blocked` | `interrupted`) each action while preserving partial evidence on step-cap/abort and reconciling crashed runs via `markInterruptedRuns()`. `decision-provider.js` additionally enforces strict loopback-only local endpoints, `redirect: "error"`, and hard timeout/response-byte caps (`256 KiB`).
- **Where to look:**
  - `src/actions.js` (`availableActions`, `chooseAction`, `buildActionArgs`, `< 0.35` confidence gate)
  - `src/app.js` (`runSearch` bounded `maxSteps` loop with pre/post-step `checkpoint()` and partial-evidence preservation)
  - `src/runs.js` (`saveRun` queued `0o600` atomic write + `markInterruptedRuns`)
  - `src/decision-provider.js` (`normalizeLoopbackEndpoint`, `redirect: "error"`, `MAX_RESPONSE_BYTES` + bounded timeout)
- **Target module/layer in our repo:**
  - `packages/core/src/state/pipeline-state.ts` & `packages/cli/src/util/fs-atomic.ts` (queued per-step `0o600` atomic checkpointing and interrupted-run recovery for resumable runs after exit 2 / HTTP 402)
  - `packages/cli/src/commands/{plan.ts,tdd-red.ts,tdd-green.ts,build-fix.ts}` (bounded decide-act-observe loop selecting from deterministic, repo-state-derived typed action allowlists to contain prompt injection from untrusted issues/diffs)
  - `packages/cli/src/client/gateway-client.ts` (`redirect: "error"` + bounded response-byte guardrails)

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| DeerFlow | `bytedance/deer-flow` | `research-task` | `ABSORB` | Extractable ordered tool-loop middlewares (`GuardrailMiddleware`, `ReadBeforeWriteMiddleware` SHA-256 gate, `ToolOutputBudgetMiddleware`), digest-aware `LoopDetectionMiddleware`, and zero-embedding markdown `DeerMem` ranking/eviction (MIT, Python). |
| gpt-researcher | `assafelovic/gpt-researcher` | `research-task` | `REJECT` | Python/LangChain web-scraping and citation-report suite with unsandboxed host scrapers and standard LangChain compression; no distinct transferable CI coding-agent harness pattern (Apache-2.0, Python). |
| AutoResearchClaw | `aiming-lab/AutoResearchClaw` | `research-task` | `REJECT` | 23-stage Python academic paper-writing pipeline with regex code-fence repair and embedding-coupled memory decay subsumed by `DeerFlow`'s `DeerMem` (MIT, Python). |
| MiroThinker | `MiroMindAI/MiroThinker` | `research-task` | `ABSORB` | Extractable sliding-window `keep_tool_result` pruning (`keep5`), `ensure_summary_context` headroom check, `MAX_CONSECUTIVE_ROLLBACKS` turn guard, and isolated multi-run benchmark/cost eval harness (Apache-2.0, Python). |
| openagents | `OpenAgentsInc/openagents` | `research-task` | `REJECT` | Non-OSI `LicenseRef-MITNC-1.0` ("MIT + NO CLAUDE License") explicitly forbids Anthropic/Claude use with viral flow-down; also an off-scope desktop/mobile/GPU/Bitcoin-L2 Effect v4.2 suite (TypeScript). |
| Jev Social | `socai-io/jev-social` | `research-task` | `ABSORB` | Zero-dep Node 22 ESM reference for dynamic typed-action allowlists (`< 0.35` confidence gate) resisting prompt injection plus queued `0o600` per-step atomic checkpointing and interrupted-run recovery (MIT, JavaScript). |
