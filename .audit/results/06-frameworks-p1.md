# Audit Results — Batch `06-frameworks-p1`

- **Batch ID:** `06-frameworks-p1`
- **Category:** `frameworks` — Frameworks, Part 1/2
- **Project Count:** `14`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 7 | REJECT: 7`
- **Baseline:** `.audit/repo-profile.md` (`ecc-github-agents`, TypeScript `5.9.3` / Node `>=22` pure ESM, Apache-2.0, zero-key OIDC gateway, 4 transitive runtime deps, headless GitHub Actions CI)

---

### n8n (`n8n-io/n8n`)
- **URL:** https://github.com/n8n-io/n8n
- **Category:** `frameworks`
- **SPDX License:** `NOASSERTION` (Sustainable Use License 1.0 + proprietary `.ee.` Enterprise License; non-OSI Fair-code)
- **Primary Language:** TypeScript
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Non-OSI Fair-code (Sustainable Use License 1.0 + `.ee.` Enterprise) low-code visual workflow suite with 400+ integrations; wrong interactive product model for headless GitHub Actions CI and no transferable harness pattern beyond our existing container/static isolation.

---

### AutoGPT (`Significant-Gravitas/AutoGPT`)
- **URL:** https://github.com/Significant-Gravitas/AutoGPT
- **Category:** `frameworks`
- **SPDX License:** `NOASSERTION` (dual-tree: Polyform Shield License for `autogpt_platform/`; `MIT` for `classic/`)
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Bloated Python visual agent platform licensed under non-OSI Polyform Shield (`autogpt_platform/`); its classic Docker workspace containment duplicates our existing Plane 1/3 container and path guards while Mem0/graph blocks do not fit our headless Node 22 CI pipeline.

---

### Dify (`langgenius/dify`)
- **URL:** https://github.com/langgenius/dify
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0` (verified via live GitHub API and root `LICENSE`, despite catalog `restricted (Fair-code)` label)
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavyweight Python low-code visual LLM/RAG web application suite deployed via multi-container Docker Compose; wrong UI/platform surface for headless CI agents, and its seccomp execution sandbox lives in a separate repository (`langgenius/dify-sandbox`) rather than here.

---

### langflow (`langflow-ai/langflow`)
- **URL:** https://github.com/langflow-ai/langflow
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python React Flow drag-and-drop visual DAG UI over LangChain/LangGraph that executes custom Python components directly in the host backend process with zero sandboxing; wrong product paradigm and security posture for headless CI automation.

---

### langchain (`langchain-ai/langchain`)
- **URL:** https://github.com/langchain-ai/langchain
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Composable v1 agent middleware pipeline with four concrete mechanisms directly transferable to our TS loop and gateway: (1) model-agnostic `ClearToolUsesEdit` context editing that replaces stale tool-result bodies with a `[cleared]` placeholder once tokens cross a threshold while pinning the `keep` (`3`) most recent tool outputs and respecting `exclude_tools` and `clear_at_least`; (2) `SummarizationMiddleware` using a structured checklist extraction prompt (`## SESSION INTENT`, completed actions, constraints) before overflowing context; (3) `ToolCallLimitMiddleware` for hard per-run/per-tool invocation bounds; and (4) `ModelFallbackMiddleware` for ordered multi-provider failover. (Rejected for ADOPT because it is a heavyweight Python kitchen-sink framework.)
- **Where to look:**
  - `libs/langchain_v1/langchain/agents/middleware/context_editing.py` (`ClearToolUsesEdit`, `ContextEdit`)
  - `libs/langchain_v1/langchain/agents/middleware/summarization.py` (`DEFAULT_SUMMARY_PROMPT`, `SummarizationMiddleware`)
  - `libs/langchain_v1/langchain/agents/middleware/tool_call_limit.py`
  - `libs/langchain_v1/langchain/agents/middleware/model_fallback.py`
- **Target module/layer in our repo:**
  - `packages/cli/src/context/context-gate.ts` (replace coarse whole-segment drop and premature exit-2 hard-stop with tool-output clearing + structured pre-overflow summarization — Gap #4)
  - `packages/cli/src/commands/tdd-red.ts`, `packages/cli/src/commands/tdd-green.ts`, `packages/cli/src/commands/build-fix.ts` (bounded multi-turn tool loop enforcing `ECC_MAX_TURNS` — Gap #1)
  - `packages/gateway/src/providers/index.ts` and `packages/gateway/src/server-complete.ts` (ordered provider failover chain — Gap #6)

---

### browser-use (`browser-use/browser-use`)
- **URL:** https://github.com/browser-use/browser-use
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python Chrome DevTools Protocol (CDP) stealth browser-automation framework for navigating live websites; outside `ecc-github-agents`'s headless GitHub Actions code-review/TDD domain with no transferable CI harness pattern.

---

### Flowise (`FlowiseAI/Flowise`)
- **URL:** https://github.com/FlowiseAI/Flowise
- **Category:** `frameworks`
- **SPDX License:** `NOASSERTION` (dual: `Apache-2.0` + commercial license in `packages/server/src/enterprise/LICENSE.md`)
- **Primary Language:** TypeScript
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Archived repository (`archived: true` on GitHub; README announces archival) for a drag-and-drop low-code LangChain UI with mixed commercial enterprise licensing; dead and architecturally irrelevant to headless CI automation.

---

### llama-index (`run-llama/llama_index`)
- **URL:** https://github.com/run-llama/llama_index
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Dual-tier token-budgeted `Memory` controller (`token_limit`, `chat_history_token_ratio = 0.7`, `token_flush_size`) paired with pluggable `BaseMemoryBlock` extractors — specifically `FactExtractionMemoryBlock`, which flushes overflowed FIFO turns into deduplicated `<fact>` entries compared against `<existing_facts>` and runs a self-contained condense pass (`DEFAULT_FACT_CONDENSE_PROMPT`) whenever stored facts exceed `max_facts`. (Rejected for ADOPT because it is a large Python document/RAG framework.)
- **Where to look:**
  - `llama-index-core/llama_index/core/memory/memory.py` (`Memory`, `token_limit`, `chat_history_token_ratio`, `token_flush_size`)
  - `llama-index-core/llama_index/core/memory/memory_blocks/fact.py` (`FactExtractionMemoryBlock`, `DEFAULT_FACT_EXTRACT_PROMPT`, `DEFAULT_FACT_CONDENSE_PROMPT`)
- **Target module/layer in our repo:**
  - `packages/cli/src/commands/memory-compact.ts` (upgrade write-only `.ecc/memory/team/mem_*.md` compaction with deduplicated fact extraction and bounded condensation — Gap #3)
  - `packages/cli/src/context/context-gate.ts` and `packages/cli/src/commands/plan.ts` (inject fixed token-ratio memory blocks alongside active prompt context — Gaps #3 & #4)

---

### langgraph (`langchain-ai/langgraph`)
- **URL:** https://github.com/langchain-ai/langgraph
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Superstep-based durable state-machine checkpointing and interrupt/resume protocol: (1) versioned `Checkpoint` snapshots (`channel_versions`, `versions_seen`, `updated_channels`) with write-ahead `pending_writes` in `CheckpointTuple` so a process crash or budget/context halt mid-superstep does not re-execute already-completed side effects on resume; (2) bounded delta-snapshot compaction (`counters_since_delta_snapshot`, `DELTA_MAX_SUPERSTEPS_SINCE_SNAPSHOT`) preventing unbounded ancestor replay; and (3) first-class `Interrupt` / `Command(resume=...)` pause-and-resume semantics across workflow boundaries. (Rejected for ADOPT because this repo is Python.)
- **Where to look:**
  - `libs/checkpoint/langgraph/checkpoint/base/__init__.py` (`Checkpoint`, `CheckpointTuple`, `ChannelVersions`, `counters_since_delta_snapshot`)
  - `libs/langgraph/langgraph/types.py` (`Interrupt`, `RetryPolicy`, `TimeoutPolicy`, `StateSnapshot`)
  - `libs/langgraph/langgraph/pregel/_checkpoint.py` and `libs/langgraph/langgraph/pregel/_loop.py`
- **Target module/layer in our repo:**
  - `packages/core/src/state/pipeline-state.ts` (add versioned step checkpoints and write-ahead `pending_writes` journal for crash-safe resumption — Gap #3)
  - `packages/cli/src/commands/tdd-red.ts`, `packages/cli/src/commands/tdd-green.ts`, `packages/cli/src/commands/build-fix.ts`, and `.github/workflows/reusable-agent-tdd.yml` (durable resume after `ContextGateExceededError` exit 2, HTTP `402` budget stops, or Gate 1 human approval pauses — Gap #3)

---

### agno (`agno-agi/agno`)
- **URL:** https://github.com/agno-agi/agno
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two concrete, directly portable harness patterns: (1) **Searchable-Archive Context Compaction** that replaces old turns with a summary while persisting verbatim folds to an on-disk `CompactionArchive` with chunked summarization (`DEFAULT_SUMMARIZE_CHAR_BUDGET = 400_000`) and strictly bounded recall caps (`_SEARCH_MAX_CONTEXT_LINES = 10`, `_SEARCH_LINE_CHARS = 500`, `_SEARCH_OUTPUT_CHARS = 8_000`, `_SEARCH_MAX_FOLDS = 20`) so neither compaction nor archive lookup can re-overflow context; and (2) **Deterministic Tool-Call Reliability Eval Harness** (`ReliabilityResult` tracking `passed_tool_calls`, `failed_tool_calls`, `missing_tool_calls`, `additional_tool_calls`, `passed_argument_checks`, `failed_argument_checks`, with recursive evidence collection and CI-assertable `assert_passed()`). (Rejected for ADOPT because it is a Python AgentOS/FastAPI suite.)
- **Where to look:**
  - `libs/agno/agno/compaction/compaction.py` and `libs/agno/agno/compaction/archive.py`
  - `libs/agno/agno/eval/reliability.py` (`ReliabilityResult`, `_collect_member_evidence`)
  - `libs/agno/agno/guardrails/prompt_injection.py` (minimal zero-LLM lexical fast-path pattern)
- **Target module/layer in our repo:**
  - `packages/cli/src/context/context-gate.ts` (archive-backed bounded compaction instead of lossy segment dropping — Gap #4)
  - `packages/cli/test/` and `packages/gateway/src/providers/mock.ts` (build deterministic CI tool-call & review/coding reliability eval suite — Gap #7)

---

### mastra (`mastra-ai/mastra`)
- **URL:** https://github.com/mastra-ai/mastra
- **Category:** `frameworks`
- **SPDX License:** `NOASSERTION` (dual: `Apache-2.0` for non-`ee/` code + source-available Mastra Enterprise Edition License v2.0 in `ee/LICENSE` covering `@mastra/core/auth/ee`, `@mastra/core/agent-builder/ee`, `@mastra/editor/ee`)
- **Primary Language:** TypeScript
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Highest-affinity TypeScript + Zod v4 reference designs closing four verified gaps (rejected for ADOPT because `@mastra/core` bundles source-available `ee/` paths under a non-OSI production-restricting license, pulls 31 direct dependencies including `posthog-node` telemetry, `hono`, `ws`, `execa`, and `xxhash-wasm`, and takes over the LLM provider/server layer conflicting with our 4-dep footprint and zero-key OIDC `packages/gateway`): (1) **Fail-Closed `TripWire` Input/Output Guardrail Processors** (`PromptInjectionDetector` with `'block' | 'warn' | 'filter' | 'rewrite'`, confidence threshold, and `ModelErrorStrategy`; `SystemPromptScrubber` with buffered stream checks; `ToolCallFilter`); (2) **Progressive `SkillsProcessor` Disclosure** that injects only `<available_skills>` L1 metadata into the system prompt and resolves full instructions on demand via `skill`/`skill_search`/`skill_read` tools with sandbox path-alias remapping (`formatLocation` + `registerLocationAlias`); and (3) **Incremental `RunJournal` with Step Stubbing & Lazy Hydration** (`diffState` state patches with automatic full-snapshot rollover when cumulative patches exceed state size, plus `WeakSet`-tracked `stubStepResult` eviction).
- **Where to look:**
  - `packages/core/src/processors/processors/prompt-injection-detector.ts`, `packages/core/src/processors/processors/system-prompt-scrubber.ts`, `packages/core/src/processors/processors/tool-call-filter.ts`, and `packages/core/src/agent/trip-wire.ts`
  - `packages/core/src/processors/processors/skills.ts` and `packages/core/src/skills/agent-skills-resolver.ts`
  - `packages/core/src/workflows/run-journal.ts`
- **Target module/layer in our repo:**
  - `packages/core/src/security/` and `packages/gateway/src/server-complete.ts` (runtime prompt-injection TripWire and pre/post-tool policy filter on untrusted PR diffs/issues — Gap #8)
  - `packages/cli/src/assets/ecc-asset-loader.ts` and `packages/core/src/routing/bm25-router.ts` (replace eager `<=64 KB` full `SKILL.md` prompt dumps with progressive L1 catalog + on-demand L2/L3 skill loading — Gap #4)
  - `packages/core/src/state/pipeline-state.ts` (delta-patched run journal and evicted step stubs — Gap #3)

---

### semantic-kernel (`microsoft/semantic-kernel`)
- **URL:** https://github.com/microsoft/semantic-kernel
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** C# (also Python and Java SDKs)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two clean enterprise-grade contracts: (1) **Vendor-Neutral OpenTelemetry GenAI Semantic Conventions** defining standardized span/metric attributes (`gen_ai.operation.name`, `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.response.finish_reason`, `gen_ai.tool.call.id`, `gen_ai.tool.name`, `error.type`) and role-mapped events cleanly separated from vendor exporters; and (2) **Composable `next(context)` Filter Pipeline** splitting `PromptRenderContext` (pre-send prompt inspection/rewrite/block) from `AutoFunctionInvocationContext` (pre/post tool execution carrying `request_sequence_index`, `function_sequence_index`, `function_count`, cached `function_result` substitution, and `terminate: bool` to short-circuit runaway loops). (Rejected for ADOPT because it is a C#/Python/Java SDK suite.)
- **Where to look:**
  - `python/semantic_kernel/utils/telemetry/model_diagnostics/gen_ai_attributes.py` and `python/semantic_kernel/utils/telemetry/model_diagnostics/decorators.py`
  - `python/semantic_kernel/filters/auto_function_invocation/auto_function_invocation_context.py` and `python/semantic_kernel/filters/prompts/prompt_render_context.py`
- **Target module/layer in our repo:**
  - `packages/core/src/logging/structured-logger.ts`, `packages/gateway/src/server-complete.ts`, and `packages/gateway/src/ledger/jsonl-ledger.ts` (emit standard OTel `gen_ai.*` spans, token/cache metrics, and `traceparent` correlation — Gap #7)
  - `packages/cli/src/client/gateway-client.ts` (pre-send prompt-render filter and tool-loop `terminate` guard — Gaps #1 & #8)

---

### Haystack (`deepset-ai/haystack`)
- **URL:** https://github.com/deepset-ai/haystack
- **Category:** `frameworks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two compact, well-engineered mechanisms: (1) **NaN-Safe Hybrid Retrieval Rank Fusion (`DocumentJoiner`)** combining heterogeneous scoring signals via `RECIPROCAL_RANK_FUSION` and `DISTRIBUTION_BASED_RANK_FUSION` with explicit `_finite_score()` sanitization so missing/NaN/infinite scores from any retriever never poison merged rankings; and (2) **Minimal 6-Point Agent Hook Protocol & Explicit Exit Reasons** (`BEFORE_RUN`, `AFTER_RUN`, `BEFORE_LLM`, `BEFORE_TOOL`, `AFTER_TOOL`, `ON_EXIT` paired with typed `exit_conditions`, `exit_reason`, and `max_agent_steps` loop budget). (Rejected for ADOPT because it is a Python RAG/pipeline orchestration framework.)
- **Where to look:**
  - `haystack/components/joiners/document_joiner.py` (`JoinMode`, `DocumentJoiner`, `_finite_score`) and `haystack/utils/misc.py` (`_reciprocal_rank_fusion`)
  - `haystack/hooks/protocol.py` (`Hook`, `HookPoint`, `VALID_HOOK_POINTS`) and `haystack/components/agents/agent.py`
- **Target module/layer in our repo:**
  - `packages/core/src/routing/bm25-router.ts` (fuse lexical BM25F scores with path/extension heuristics and future memory/symbol retrievers via RRF — Gap #4)
  - `packages/cli/src/assets/ecc-asset-loader.ts` and `packages/cli/src/commands/` (wire the 6-point hook lifecycle so bundled `ecc-universal` `hooks/` actually execute during bounded agent runs — Gap #1)

---

### Stagehand (`browserbase/stagehand`)
- **URL:** https://github.com/browserbase/stagehand
- **Category:** `frameworks`
- **SPDX License:** `MIT`
- **Primary Language:** TypeScript
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Browser-automation SDK mixing natural-language DOM actions (`act`/`extract`/`observe`) with Playwright/CDP over live websites; inapplicable to `ecc-github-agents`'s headless GitHub Actions code-review/TDD pipeline and brings browser runtime baggage with no transferable CI harness pattern.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| n8n | `n8n-io/n8n` | `frameworks` | `REJECT` | Non-OSI Fair-code (Sustainable Use License + `.ee.` Enterprise) visual low-code workflow suite; wrong interactive product model for headless CI. |
| AutoGPT | `Significant-Gravitas/AutoGPT` | `frameworks` | `REJECT` | Bloated Python visual agent platform under non-OSI Polyform Shield (`autogpt_platform/`); duplicates our existing container/path isolation. |
| Dify | `langgenius/dify` | `frameworks` | `REJECT` | Heavyweight Python low-code visual LLM/RAG web suite (`Apache-2.0`); wrong UI/platform surface and seccomp sandbox lives in a separate repo. |
| langflow | `langflow-ai/langflow` | `frameworks` | `REJECT` | Python React Flow low-code visual DAG UI executing arbitrary Python directly on the host with zero sandboxing. |
| langchain | `langchain-ai/langchain` | `frameworks` | `ABSORB` | Steal v1 middleware patterns (`ClearToolUsesEdit`, `SummarizationMiddleware`, `ToolCallLimitMiddleware`, `ModelFallbackMiddleware`) for ContextGate, tool loops, and failover. |
| browser-use | `browser-use/browser-use` | `frameworks` | `REJECT` | Python CDP stealth browser-automation framework; completely outside headless GitHub Actions code-review/TDD scope. |
| Flowise | `FlowiseAI/Flowise` | `frameworks` | `REJECT` | Archived repository (`archived: true`) for a drag-and-drop low-code LangChain UI with mixed commercial enterprise licensing. |
| llama-index | `run-llama/llama_index` | `frameworks` | `ABSORB` | Steal token-ratio-budgeted `Memory` + deduplicated `FactExtractionMemoryBlock` (extract + condense) to upgrade write-only `.ecc/memory/team/` into active retrieval. |
| langgraph | `langchain-ai/langgraph` | `frameworks` | `ABSORB` | Steal superstep `Checkpoint` + write-ahead `pending_writes` + `Interrupt`/`Command` resume protocol for crash/budget/exit-2 durable CI resumption. |
| agno | `agno-agi/agno` | `frameworks` | `ABSORB` | Steal searchable `CompactionArchive` with bounded recall caps and deterministic `ReliabilityResult` tool-call/argument assertion eval harness. |
| mastra | `mastra-ai/mastra` | `frameworks` | `ABSORB` | Steal TS + Zod v4 `PromptInjectionDetector`/`TripWire`, progressive L1/L2/L3 `SkillsProcessor`, and delta-patched `RunJournal` (cannot ADOPT due to `ee/LICENSE` + 31 deps incl. `posthog-node`). |
| semantic-kernel | `microsoft/semantic-kernel` | `frameworks` | `ABSORB` | Steal vendor-neutral OTel `gen_ai.*` semantic-convention diagnostics and 3-stage `next(context)` prompt/tool filter chain with `terminate` short-circuit. |
| Haystack | `deepset-ai/haystack` | `frameworks` | `ABSORB` | Steal NaN-safe `DocumentJoiner` Reciprocal Rank Fusion for hybrid `bm25-router.ts` routing and 6-point agent hook protocol (`BEFORE_TOOL`/`AFTER_TOOL`/`ON_EXIT`). |
| Stagehand | `browserbase/stagehand` | `frameworks` | `REJECT` | TypeScript Playwright/CDP browser-automation SDK for live web pages; irrelevant to headless GitHub Actions code-review/TDD automation. |
