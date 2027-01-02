# Batch Audit Results: `15-libraries-sdks`

- **Batch ID:** `15-libraries-sdks`
- **Category:** `libraries-sdks` — Libraries and SDKs
- **Project Count:** `15`
- **Verdict Summary:** `ADOPT: 1 | ABSORB: 7 | REJECT: 7`

---

### Daytona (`daytonaio/daytona`)
- **URL:** https://github.com/daytonaio/daytona
- **Category:** `libraries-sdks`
- **SPDX License:** `AGPL-3.0` (verified in `v0.190.0/LICENSE`; `main` has no `LICENSE` file and `spdx_id: null`)
- **Primary Language:** None on `main` (repo stripped to `README.md` + `assets/`; archived)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Archived and unmaintained public shell whose core moved to a closed-source private codebase in June 2026, with its final open release (`v0.190.0`) under `AGPL-3.0` (incompatible with Apache-2.0 `ADOPT`).

---

### LiteLLM (`BerriAI/litellm`)
- **URL:** https://github.com/BerriAI/litellm
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT` (core) + Proprietary BerriAI Enterprise License (`litellm/enterprise/LICENSE.md`); GitHub API reports `NOASSERTION`
- **Primary Language:** `Python` (with Rust router core)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Data-driven per-model pricing and context-window catalog (encoding per-token input/output costs, prompt-cache read/creation costs, token limits, and deprecation metadata in JSON rather than hardcoded 3-tier maps) plus multi-provider failover and cooldown routing strategies (`lowest_cost`, `lowest_latency`, `budget_limiter`). Cannot `ADOPT` due to Python/Rust stack, mixed commercial enterprise license, and duplication of our OIDC gateway.
- **Where to look:** `model_prices_and_context_window.json`, `litellm/router.py`, `litellm/router_strategy/base_routing_strategy.py`, `litellm/router_strategy/lowest_cost.py`, `litellm/router_strategy/budget_limiter.py`, `litellm/cost_calculator.py`
- **Target module/layer in our repo:** `packages/gateway/src/budget/rate-and-budget.ts` (replace static `MODEL_TIER_PRICING_USD_PER_MTOK` with per-model + cache-token pricing catalog, closing Gap 7) and `packages/gateway/src/providers/index.ts` + `packages/gateway/src/config-providers.ts` (multi-provider fallback/cooldown routing, closing Gap 6).

---

### deepagents (`langchain-ai/deepagents`)
- **URL:** https://github.com/langchain-ai/deepagents
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Four concrete context-and-tool middleware mechanisms for long-horizon harnesses: (1) content-addressed SHA-256 offloading of oversized tool/message payloads to `{artifacts_root}/blobs/<sha256>` with lightweight stubs in state; (2) prefix-cache-preserving inline tool disclosure (`ToolDisclosure`) that anchors newly disclosed tools at their conversation turn so prompt cache prefixes survive; (3) fraction-triggered `SummarizationMiddleware` (`trigger=("fraction", 0.85)`, `keep=("fraction", 0.10)`) paired with an explicit `compact_conversation` tool that persists full history to backend storage before compacting; and (4) layered `SKILL.md` progressive disclosure (`base -> user -> project -> team`, last-one-wins) over a storage-agnostic `BackendProtocol`.
- **Where to look:** `libs/deepagents/deepagents/middleware/_blob_offload.py`, `libs/deepagents/deepagents/middleware/_tool_disclosure.py`, `libs/deepagents/deepagents/middleware/summarization.py`, `libs/deepagents/deepagents/middleware/skills.py`, `libs/deepagents/deepagents/backends/protocol.py`
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts` (replace coarse `bytes/4` whole-segment dropping and exit-2 hard-stop with threshold summarization + content-addressed artifact offloading, closing Gaps 3 & 4), `packages/cli/src/assets/ecc-asset-loader.ts` + `packages/core/src/routing/bm25-router.ts` (layered progressive `SKILL.md` loading, closing Gap 4), and `packages/gateway/src/providers/anthropic.ts` (prefix-cache-safe tool disclosure, closing Gap 1).

---

### Composio (`ComposioHQ/composio`)
- **URL:** https://github.com/ComposioHQ/composio
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Managed SaaS OAuth connector platform for 2,500+ third-party apps requiring `COMPOSIO_API_KEY` and hosted cloud egress (`composio.dev`), incompatible with Zero-Key CI (`egress-policy: block`) and orthogonal to headless GitHub Actions code review/TDD pipelines.

---

### smolagents (`huggingface/smolagents`)
- **URL:** https://github.com/huggingface/smolagents
- **Category:** `libraries-sdks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python-only code-as-action framework (`src/smolagents/local_python_executor.py`) that executes LLM-generated Python snippets as its primary tool loop—wrong ecosystem (Python) and architecturally mismatched with our TypeScript/Node 22 three-plane containment model.

---

### vercel/ai (`vercel/ai`)
- **URL:** https://github.com/vercel/ai
- **Category:** `libraries-sdks`
- **SPDX License:** `Apache-2.0` (verified in root `LICENSE` and `packages/{ai,provider,provider-utils,gateway,mcp}/package.json`; GitHub API returns `NOASSERTION`)
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ADOPT`
- **Confidence:** `High`
- **Integration surface:** `library` (`ai` + `@ai-sdk/mcp`, wrapped behind a custom `@ai-sdk/provider` `LanguageModel` adapter targeting our OIDC `GatewayClient`)
- **License & stack compatibility:** Verified `Apache-2.0` across all `@ai-sdk/*` packages; pure ESM (`"type": "module"`), `engines.node: ">=22"`, `peerDependencies.zod: "^3.25.76 || ^4.1.8"` (directly matches our `zod@4.6.7`). Transitive npm audit verified `ai@7.1.23` (31 total packages) and `@ai-sdk/mcp@2.0.122` (14 total packages) are 100% pure-JS, permissive OSI (`Apache-2.0`, `MIT`, `ISC`, `AFL-2.1 OR BSD-3-Clause`), with **zero** `node-gyp`/`gypfile` native bindings and **zero** `preinstall`/`install`/`postinstall` scripts.
- **What it replaces or adds in our repo:** Directly closes **Gap 1** (replaces single-shot completions and regex `extractModelJson` in `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix,review-dimension}.ts` with bounded multi-step `ToolLoopAgent` / `generateText`, native Zod v4 `Output.object()` structured outputs, streaming, and `@ai-sdk/mcp` client support) and accelerates **Gap 7** (built-in OpenTelemetry instrumentation with credential-redacted telemetry copies in `packages/ai/src/telemetry/redact-telemetry-credentials.ts` plus `ai/test` mock models). Routing calls through a custom `@ai-sdk/provider` adapter backed by `packages/cli/src/client/gateway-client.ts` preserves Zero-Key OIDC CI and Three-Plane Isolation (Plane 2 passes `tools: {}`).
- **Adoption risk:** (1) Expands runtime dependency count from 4 to ~31 packages—notably `ai@7.1.23` pulls `@ai-sdk/gateway` -> `@vercel/oidc` -> `execa` even when unused; mitigate by strictly disabling Vercel cloud gateway model strings, enforcing `GatewayClient`-only model instantiation, and verifying `npm audit --audit-level=high && npm audit signatures` in CI. (2) Rapid major-version cadence (`ai@7.x`); mitigate by pinning versions and isolating `ai` imports behind a thin facade in `packages/cli/src/client/`. (Mutually exclusive with `@openai/agents-core` for the core TS agent loop.)

---

### pydantic-ai (`pydantic/pydantic-ai`)
- **URL:** https://github.com/pydantic/pydantic-ai
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Four production-grade harness mechanisms: (1) CI-aware evaluation framework (`pydantic_evals`) with dataset/trajectory evaluators, LLM-as-a-judge grading, and automatic GitHub Actions OpenTelemetry `vcs.*`/`cicd.*` provenance attribution that avoids `issue_comment`/`workflow_run` ref-mismatch pitfalls; (2) in-flight usage reservation (`_usage_reservations.py`) that reserves approved tool calls and model requests before completion so concurrent subagents or parallel tool batches cannot overshoot budget/turn limits; (3) lowest-authority-wins workspace path trust hierarchy (`'none' < 'user' < 'operator'` in `_authority_paths.py`); and (4) fail-closed egress proxy capability with literal cloud-metadata IP blocking (`capabilities/egress.py`) plus formal threat modeling (`THREAT_MODEL.md`).
- **Where to look:** `pydantic_evals/pydantic_evals/dataset.py`, `pydantic_evals/pydantic_evals/_ci_provenance.py`, `pydantic_evals/pydantic_evals/evaluators/llm_as_a_judge.py`, `pydantic_ai_slim/pydantic_ai/_usage_reservations.py`, `pydantic_ai_slim/pydantic_ai/workspaces/_authority_paths.py`, `pydantic_ai_slim/pydantic_ai/capabilities/egress.py`, `THREAT_MODEL.md`
- **Target module/layer in our repo:** New eval suite alongside `packages/cli/test/` + `packages/core/src/logging/structured-logger.ts` (CI-attributed evals & OTel `vcs.*`/`cicd.*`/`gen_ai.*` spans, closing Gap 7), `packages/gateway/src/budget/rate-and-budget.ts` (in-flight USD/request reservations for concurrent turns, closing Gap 6), and `packages/core/src/security/path-guard.ts` (path-level trust authority enforcement for untrusted diffs/issues, closing Gap 8).

---

### E2B (`e2b-dev/E2B`)
- **URL:** https://github.com/e2b-dev/E2B
- **Category:** `libraries-sdks`
- **SPDX License:** `Apache-2.0` (repo root) / `MIT` (`packages/js-sdk/package.json`)
- **Primary Language:** `Python` (plus TypeScript client SDK `packages/js-sdk/`)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Client SDK/CLI for hosted Firecracker cloud sandboxes (`e2b.dev`) requiring `E2B_API_KEY` and outbound network egress (violating Zero-Key CI and `egress-policy: block`), while self-hosting requires bare-metal/nested-KVM infrastructure (in separate `e2b-dev/infra`) unavailable on standard GitHub Actions runners.

---

### strands-agents (`strands-agents/harness-sdk`)
- **URL:** https://github.com/strands-agents/harness-sdk
- **Category:** `libraries-sdks`
- **SPDX License:** `Apache-2.0` (`LICENSE.APACHE`)
- **Primary Language:** `TypeScript` (polyglot monorepo with `harness-ts/`, `harness-py/`, `harness-rs/`)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot `ADOPT` `@strands-agents/harness` because `harness-ts/package.json` is pre-release (`0.0.1-development`) and pulls native/install-script and cloud-heavy runtime deps (`esbuild`, `tsx`, `@pydantic/monty`, `@aws-sdk/client-bedrock-*`). Worth absorbing: (1) file-based Markdown memory manager (`memory.ts`) that refuses symlinked folders (`refuseLinkedFolder`), distills facts on turn boundaries, injects recalled `<memory>` entries pre-turn, and wraps stores in a `writable: false` read-only view for subagents so throwaway subtasks cannot pollute shared memory; (2) explicit opt-in single-init OTel exporter (`telemetry.ts`) reading `OTEL_TRACES_EXPORTER` (`otlp`/`console`/`none`) and defaulting to *off* so CI runs never stall trying to reach `localhost:4318`; and (3) pluggable pre-tool policy interventions (`interventions.ts`) + canonical model capabilities/limits manifest (`shared/model-info.json`).
- **Where to look:** `harness-ts/src/memory.ts`, `harness-ts/src/folders.ts`, `harness-ts/src/telemetry.ts`, `harness-ts/src/interventions.ts`, `shared/model-info.json`
- **Target module/layer in our repo:** `packages/cli/src/commands/memory-compact.ts` and `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` (actually read/inject `.ecc/memory/team/` with read-only worker views, closing Gap 3), `packages/core/src/logging/structured-logger.ts` (opt-in single-init OTel tracing, closing Gap 7), and `packages/core/src/security/` (pre-tool policy interventions, closing Gap 8).

---

### Steel (`steel-dev/steel-browser`)
- **URL:** https://github.com/steel-dev/steel-browser
- **Category:** `libraries-sdks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Headless Chrome/Playwright browser-session infrastructure (stealth, residential proxies, CAPTCHA solving) for web-scraping agents—wrong domain for headless GitHub Actions code review/TDD pipelines running under `egress-policy: block`.

---

### Cloudflare Agents (`cloudflare/agents`)
- **URL:** https://github.com/cloudflare/agents
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Runtime-locked to Cloudflare Workers/Durable Objects (unsuitable for `ADOPT` on Node 22/GHA/Cloud Run), but ships three clean, portable patterns: (1) an idempotent side-effect action ledger (`EFFECT_TASK` run-once-per-key using canonical `stableStringify`) paired with durable pause/approval parking (`DECISION_TASK`); (2) UTF-16 surrogate-pair-safe string truncation (`sliceWellFormed`) so context trimming never emits invalid UTF-16/JSON; and (3) separating progress-resetting stuck-turn windows from bounded-work runaway-loop guards rather than using blunt wall-clock ceilings.
- **Where to look:** `packages/think/src/action-ledger.ts`, `packages/think/src/slice-well-formed.ts`, `design/rfc-chat-recovery-work-budget.md`
- **Target module/layer in our repo:** `packages/core/src/state/pipeline-state.ts` (idempotent step checkpointing & progress-aware stall/work-budget tracking, closing Gaps 2 & 3) and `packages/cli/src/context/context-gate.ts` (surrogate-pair-safe truncation, closing Gap 4).

---

### Agent Sandbox (`kubernetes-sigs/agent-sandbox`)
- **URL:** https://github.com/kubernetes-sigs/agent-sandbox
- **Category:** `libraries-sdks`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Go`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Go Kubernetes CRD/controller (`Sandbox`, `SandboxWarmPool`, `SandboxClaim`) that explicitly delegates actual kernel/VM isolation to Kubernetes `RuntimeClass` (gVisor/Kata); incompatible with our GitHub Actions + Cloud Run stack and provides no standalone non-Kubernetes isolation primitive.

---

### openai-agents-js (`openai/openai-agents-js`)
- **URL:** https://github.com/openai/openai-agents-js
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Although `@openai/agents-core@0.25.0` is pure-JS (6 transitive packages, zero install scripts, Node 22, Zod v4), it hard-depends on `openai` and models its protocol around OpenAI's Responses API—making `vercel/ai` the stronger provider-agnostic `ADOPT` while we absorb three superior security & editing primitives from `openai-agents-js`: (1) 3-way pre/post-tool guardrails (`allow` | `rejectContent` | `throwException` tripwire) plus parallel input/output guardrails; (2) strict sandbox path-grant and mount-credential-exposure guards (`pathGrants.ts` rejecting `..`, backslashes, root `/`, and `snake_case` drift; `mountSecurity.ts` redacting cloud credential fields and enforcing explicit exposure acknowledgment); and (3) a typed `Editor` host interface (`createFile`/`updateFile`/`deleteFile`) applying V4A diffs instead of whole-file overwrites.
- **Where to look:** `packages/agents-core/src/toolGuardrail.ts`, `packages/agents-core/src/guardrail.ts`, `packages/agents-core/src/sandbox/pathGrants.ts`, `packages/agents-core/src/sandbox/mountSecurity.ts`, `packages/agents-core/src/editor.ts`
- **Target module/layer in our repo:** `packages/core/src/security/path-guard.ts` + new pre/post-tool guardrail middleware in `packages/core/src/security/` (runtime prompt-injection and tool-policy firewall + mount/path hardening, closing Gaps 5 & 8) and `packages/core/src/schemas/index.ts` + `packages/cli/src/commands/{tdd-red,tdd-green,build-fix}.ts` (patch-based `Editor` diff application replacing whole-file `ProposedFileEditSchema` overwrites, closing Gap 1).

---

### open-harness (`MaxGfeller/open-harness`)
- **URL:** https://github.com/MaxGfeller/open-harness
- **Category:** `libraries-sdks`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Too young/single-maintainer for `ADOPT` (`v0.7.0`, 629 stars, last pushed `2026-07-17`, pinned to older `ai@^6.0.97` rather than `ai@7.x`), but provides three crisp TypeScript reference patterns built directly on `vercel/ai`: (1) composable `AsyncGenerator` runner middleware (`withCompaction` driven by real `lastInputTokens` from `step.done` vs `contextWindow - reservedTokens`; `withHooks` for `onBeforeSend`/`onAfterResponse`/`onError`); (2) progressive `SKILL.md` disclosure via an XML-indexed `skill` tool (`<available_skills><skill><name>...<description>...</skill></available_skills>`) that only loads full skill bodies on demand; and (3) bounded filesystem inspection tools (`create-fs-tools.ts`: 32 KB output cap, 2,000-line cap, binary extension denylist) over a pluggable `FsProvider` (`@openharness/provider-vfs`).
- **Where to look:** `packages/core/src/middleware/compaction.ts`, `packages/core/src/middleware/hooks.ts`, `packages/core/src/skills.ts`, `packages/core/src/tools/skill.ts`, `packages/core/src/tools/create-fs-tools.ts`, `packages/core/src/providers/types.ts`
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts` (real token-based auto-compaction middleware, closing Gap 4), `packages/cli/src/assets/ecc-asset-loader.ts` + `packages/core/src/routing/bm25-router.ts` (on-demand `skill` tool + wiring unused `ecc-universal` `hooks/`, closing Gaps 1 & 4), and `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` (bounded on-demand FS tools so write/fix commands can inspect repo files and real CI logs, closing Gaps 1 & 2).

---

### Community-curated agent lists (`awelist/awesome-ai-agents`)
- **URL:** https://github.com/awelist/awesome-ai-agents
- **Category:** `libraries-sdks`
- **SPDX License:** `CC0-1.0` (badge in README; GitHub API `spdx_id: null`)
- **Primary Language:** `Python` (link-checker script only; content is Markdown)
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Curated Markdown awesome-list of external links with no agent library, runtime, or extractable engineering pattern.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| Daytona | `daytonaio/daytona` | `libraries-sdks` | `REJECT` | Archived public shell after core moved closed-source; final open tag `v0.190.0` is `AGPL-3.0`. |
| LiteLLM | `BerriAI/litellm` | `libraries-sdks` | `ABSORB` | Absorb JSON per-model/cache pricing catalog and multi-provider failover/cooldown routing for `packages/gateway`. |
| deepagents | `langchain-ai/deepagents` | `libraries-sdks` | `ABSORB` | Absorb SHA-256 blob offload, prefix-cache-safe tool disclosure, fraction summarization, and layered `SKILL.md` middleware. |
| Composio | `ComposioHQ/composio` | `libraries-sdks` | `REJECT` | Hosted SaaS OAuth connector suite requiring `COMPOSIO_API_KEY` and external egress; incompatible with Zero-Key CI. |
| smolagents | `huggingface/smolagents` | `libraries-sdks` | `REJECT` | Python code-as-action agent library incompatible with our TypeScript/Node 22 three-plane containment design. |
| vercel/ai | `vercel/ai` | `libraries-sdks` | `ADOPT` | Pure-JS Apache-2.0 Node 22 ESM + Zod v4 SDK (`ai` + `@ai-sdk/mcp`, 0 install scripts) closing tool-loop, structured-output, MCP, and OTel gaps via custom `GatewayClient` provider. |
| pydantic-ai | `pydantic/pydantic-ai` | `libraries-sdks` | `ABSORB` | Absorb GHA CI-provenance evals (`pydantic_evals`), concurrent `_usage_reservations`, path trust authorities, and fail-closed egress rules. |
| E2B | `e2b-dev/E2B` | `libraries-sdks` | `REJECT` | Client SDK for hosted Firecracker cloud requiring `E2B_API_KEY`/egress; self-hosting needs bare-metal KVM absent on GHA runners. |
| strands-agents | `strands-agents/harness-sdk` | `libraries-sdks` | `ABSORB` | Disqualified for ADOPT (`esbuild`/`@pydantic/monty`/AWS deps, `0.0.1-development`); absorb read-only subagent Markdown memory, opt-in OTel init, and policy interventions. |
| Steel | `steel-dev/steel-browser` | `libraries-sdks` | `REJECT` | Headless Chrome/CAPTCHA browser-session API for web agents; irrelevant to headless GitHub CI code review/TDD. |
| Cloudflare Agents | `cloudflare/agents` | `libraries-sdks` | `ABSORB` | Durable Objects runtime-locked for ADOPT; absorb keyed idempotent `action-ledger`, UTF-16 `sliceWellFormed`, and progress-vs-work-budget recovery. |
| Agent Sandbox | `kubernetes-sigs/agent-sandbox` | `libraries-sdks` | `REJECT` | Go Kubernetes CRD/controller delegating isolation to gVisor/Kata `RuntimeClass`; mismatched with GHA + Cloud Run stack. |
| openai-agents-js | `openai/openai-agents-js` | `libraries-sdks` | `ABSORB` | OpenAI-centric protocol vs `vercel/ai`; absorb 3-way `toolGuardrail` tripwires, `mountSecurity`/`pathGrants`, and V4A diff `Editor` interface. |
| open-harness | `MaxGfeller/open-harness` | `libraries-sdks` | `ABSORB` | Single-maintainer stale wrapper on `ai@6`; absorb `withCompaction`/`withHooks` middleware, XML-indexed `skill` tool, and bounded `create-fs-tools`. |
| Community-curated agent lists | `awelist/awesome-ai-agents` | `libraries-sdks` | `REJECT` | Curated Markdown link directory (`awesome-list`) with no runtime code or harness mechanism. |
