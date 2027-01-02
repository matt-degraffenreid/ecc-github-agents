# Audit Results — Batch `01-progressive-disclosure`

- **Batch ID:** `01-progressive-disclosure`
- **Category:** `progressive-disclosure` — Progressive disclosure harnesses
- **Project Count:** `7`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 4 | REJECT: 3`
- **Verification Date:** `2026-12-31` (live GitHub API inspection of metadata, licenses, directory trees, manifests, and source/docs)

---

### Headroom (`headroomlabs-ai/headroom`)

- **URL:** https://github.com/headroomlabs-ai/headroom
- **Category:** `progressive-disclosure`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python (with Rust `crates/headroom-core` PyO3 extension & native `headroom-proxy` binary; thin TS HTTP client in `sdk/typescript`)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Four concrete compression and cache-hygiene mechanisms worth clean-room porting to TypeScript (rather than adopting its Python+Rust+ONNX proxy sidecar, which duplicates `packages/gateway` and adds a non-JS runtime; note that npm `headroom-ai@0.47.0` in `sdk/typescript/src/client.ts` is only an HTTP client to that Python/Rust proxy):
  1. **Language-aware `LogCompressor`**: A stack-trace state machine that preserves blank lines inside multi-line/chained tracebacks instead of prematurely truncating, paired with conservative error deduplication that splits on the first `:`/`=` and normalizes only the trailing variable region so distinct error classes do not collapse into one hash.
  2. **`DiffCompressor` & `SmartCrusher` structural compressors**: Content-type-routed diff noise offloading (`diff_noise.rs`) and JSON/array compaction (`smart_crusher/`) that retains head/tail anchors, error-keyword entries, and statistical outliers while collapsing repetitive middle items.
  3. **Compress-and-Retrieve (CCR) reversible markers**: Replaces offloaded spans with opaque `<<ccr:...>>` pointers backed by a retrieval store (with explicit inline resolution fallback for single-turn callers) so future multi-turn tool loops can demand-fetch compressed spans instead of losing context irreversibly.
  4. **Detector-only `CacheAligner` invariant**: Strictly never mutates the system prompt (cache hot zone), but structurally parses UUIDs, ISO-8601 timestamps, JWT shapes, and MD5/SHA1/SHA256 hashes in prompt prefixes to emit cache-stability warnings and metrics.
- **Where to look:**
  - `headroom/transforms/log_compressor.py` and `crates/headroom-core/src/transforms/log_compressor.rs`
  - `headroom/transforms/diff_compressor.py`, `crates/headroom-core/src/transforms/diff_compressor.rs`, and `crates/headroom-core/src/transforms/pipeline/offloads/diff_noise.rs`
  - `crates/headroom-core/src/transforms/smart_crusher/analyzer.rs`, `anchors.rs`, `outliers.rs`, `error_keywords.rs`
  - `headroom/ccr/marker_resolution.py` and `headroom/ccr/slicing.py`
  - `headroom/transforms/cache_aligner.py`
- **Target module/layer in our repo:**
  - `packages/cli/src/commands/build-fix.ts` and `packages/core/src/state/pipeline-state.ts` (Gap #2: loss-minimizing CI failure log compression and stable `computeErrorHash` normalization)
  - `packages/core/src/review/diff-context.ts` and `packages/cli/src/context/context-gate.ts` (Gap #4: content-aware diff/JSON compression and reversible span pointers instead of dropping whole segments)
  - `packages/gateway/src/server-complete.ts` (Gap #7: detector-only prompt-cache prefix instability warnings and cache-hit telemetry)

---

### context-mode (`mksglu/context-mode`)

- **URL:** https://github.com/mksglu/context-mode
- **Category:** `progressive-disclosure`
- **SPDX License:** `Elastic-2.0` (verified verbatim in `LICENSE` as Elastic License 2.0 / ELv2 and `package.json`; GitHub API returns `NOASSERTION` — **ADOPT-Incompatible**, clean-room `ABSORB` only; also requires `node >= 24.15.0`)
- **Primary Language:** JavaScript (TypeScript source bundled with `esbuild`, ESM)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Five rigorously benchmarked, zero-LLM deterministic context-engineering and enforcement patterns (strictly clean-room reimplementation due to `Elastic-2.0`):
  1. **Post-tool-output chunk → index → BM25 select ("run, then replace", never lossy-cut)**: When a tool result exceeds `REPLACE_TRIGGER_BYTES` (`4096 B`), split on line boundaries (`chunkText`), index all chunks, and return only whole BM25-ranked chunks matching `(tool intent + current task prompt)` up to a tight return budget plus a search pointer to retrieve unshown chunks.
  2. **Deterministic budgeted-greedy compaction & session journal (`ADR-0009`)**: Score structured journal events with fixed event-kind weights (`toolerr: 900`, `prompt: 500`, `edit: 400`, `index: 200`) multiplied by turn-recency decay (`DECAY_HALF_LIFE_TURNS = 4`), greedily pack whole items into a strict byte budget (`STATE_BUDGET = 2048 B`), and downgrade overflow entries to pointers; use structural key-based **update-beats-duplicate** for `decision` records (no LLM call) and fuse BM25 + recency via **Reciprocal Rank Fusion** (`RRF_K = 60`).
  3. **Structural shell lexer/parser + Pre-Tool deny policy & hard unranged Read cap**: Recursively parse pipes, `&&`, `bash -c "..."`, and heredocs (instead of regex over raw strings) before evaluating deny rules, and hard-deny unranged file reads exceeding `OUTPUT_CAP` (`16384 B`) with a message stating real byte size and offering ranged-read/grep alternatives.
  4. **Prompt-cache safety contract (`ADR-0021`)**: Keep tool manifests and system prompt bytes identical across turns and session resumes, routing all dynamic hook/state injections strictly through append channels.
  5. **Process-tree termination (`killTree`)**: Send `SIGTERM` to POSIX process group `-pid`, wait `KILL_GRACE_MS` (`1000 ms`), then escalate to `SIGKILL` so child test runners do not leak background processes.
- **Where to look:**
  - `docs/algorithms.md` (§1–§9, constants and measured replay results)
  - `docs/architecture/adr/0009-compaction-and-memory.md` and `docs/architecture/adr/0021-prompt-cache-safety.md`
  - `src/core/compaction/candidates.ts`, `src/core/compaction/score.ts`, `src/core/compaction/render.ts`
  - `src/core/index/chunk.ts`, `src/core/index/select.ts`, `src/core/hooks/dispatch.ts`, `src/core/tools/search.ts`
  - `src/core/policy/lexer.ts`, `src/core/policy/parse.ts`, `src/core/policy/unwrap.ts`, `src/core/policy/decide.ts`, `src/core/policy/read-deny.ts`
  - `src/core/sandbox/kill.ts` and `src/core/sandbox/spawn.ts`
- **Target module/layer in our repo:**
  - `packages/cli/src/context/context-gate.ts` and `packages/cli/src/commands/memory-compact.ts` (Gaps #3, #4: deterministic checkpoint compaction/resume after exit-2 `ContextGateExceededError` and BM25+RRF retrieval of `.ecc/memory/team/mem_*.md` with update-beats-duplicate decision merging)
  - `packages/core/src/routing/bm25-router.ts` (Gap #4: RRF fusion and in-memory chunk selection for large tool outputs/skills)
  - `packages/core/src/security/workflow-shell.ts` (Gap #8: recursive shell lexer/unwrapper and pre-tool policy gate once multi-turn tools are added)
  - `actions/red-proof-gate/red-proof.mjs` (Gap #5: POSIX process-group `killTree` cleanup for LLM-generated test runs)

---

### awesome-cursorrules (`PatrickJS/awesome-cursorrules`)

- **URL:** https://github.com/PatrickJS/awesome-cursorrules
- **Category:** `progressive-disclosure`
- **SPDX License:** `CC0-1.0`
- **Primary Language:** JavaScript (static `.mdc` prompt collection + repo-hygiene lint scripts)
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** IDE-specific static collection of Cursor `.mdc` prompt files (`rules/*.mdc`) with zero harness runtime; redundant with `ecc-github-agents`'s bundled `ecc-universal@2.2.3` stack rules (`loadRulesForStacks`), extension routing (`EXT_TO_AGENT`), and BM25F skill selection.

---

### agents.md (`agentsmd/agents.md`)

- **URL:** https://github.com/agentsmd/agents.md
- **Category:** `progressive-disclosure`
- **SPDX License:** `MIT`
- **Primary Language:** TypeScript (private Next.js 16 documentation site; `"private": true` in `package.json`, not an importable package)
- **Tier:** `super simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Open **hierarchical directory-proximity `AGENTS.md` progressive disclosure convention**: resolve `AGENTS.md` files along the ancestor path from touched/diffed directories up to the repository root, applying closest-file-wins precedence so monorepos and multi-package repositories surface exact package-scoped build, lint, test, and PR conventions on demand without stuffing unrelated sub-package instructions into context. Currently `ecc-github-agents` explicitly ignores `agents.md` in `NON_RULE_FILENAMES` (`packages/cli/src/assets/ecc-asset-loader.ts:76`) and omits it from `MANIFEST_BASENAMES` (`packages/cli/src/commands/plan.ts:51-62`), leaving `plan`, `review-dimension`, `tdd-*`, and `build-fix` blind to target-repo `AGENTS.md` instructions.
- **Where to look:**
  - `README.md` (canonical minimal `AGENTS.md` structure for dev/test/PR instructions)
  - `AGENTS.md` (self-hosting example showing concise operational constraints)
  - `components/FAQSection.tsx` (closest-`AGENTS.md`-to-edited-file precedence rule and schema-free Markdown contract)
- **Target module/layer in our repo:**
  - `packages/cli/src/assets/ecc-asset-loader.ts` (add a bounded, `assertPathWithinRoot` + symlink-safe hierarchical `loadScopedAgentsMd(repoDir, targetPaths)` loader separate from ECC rule walks instead of discarding `"agents.md"`)
  - `packages/cli/src/commands/plan.ts`, `packages/cli/src/commands/review-dimension.ts`, `packages/cli/src/commands/tdd-red.ts`, `packages/cli/src/commands/tdd-green.ts`, and `packages/cli/src/commands/build-fix.ts` (Gaps #2, #4: inject directory-scoped `AGENTS.md` context into `ContextGate` segments with medium/high priority)

---

### MCP-Zero (`xfey/MCP-Zero`)

- **URL:** https://github.com/xfey/MCP-Zero
- **Category:** `progressive-disclosure`
- **SPDX License:** `MIT`
- **Primary Language:** Python (research retrieval prototype using `AzureOpenAI` embeddings + `numpy`)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** **Active two-stage hierarchical tool/skill discovery** (adaptable cleanly to local deterministic BM25F/hybrid scoring without runner-side embedding API keys):
  1. **Model-initiated `<tool_assistant>` capability request**: Instead of eagerly injecting all schemas upfront, the model emits a compact structured requirement `{server/domain, tool/operation}` when it needs a capability not currently loaded.
  2. **Coarse-to-fine hierarchical routing with non-linear score fusion**: Stage 1 filters top-`K` domains/servers using `max(description_similarity, summary_similarity)`, and Stage 2 scores candidate tools/skills only within those top domains using `final_score = (server_score * tool_similarity) * max(server_score, tool_similarity)` — suppressing cross-domain false positives while achieving large context reductions over flat catalogs.
- **Where to look:**
  - `MCP-zero/matcher.py` (`extract_tool_assistant`, `match_servers`, `match_tools` lines 65–224)
  - `MCP-zero/prompt_guide/system_ours_mcptools.prompt` (structured `<tool_assistant>` server/tool request format)
  - `MCP-zero/reformatter.py` and `MCP-zero/sampler.py` (compact server-summary + tool-schema representation)
- **Target module/layer in our repo:**
  - `packages/core/src/routing/bm25-router.ts` and `packages/cli/src/assets/ecc-asset-loader.ts` (Gap #4: upgrade flat single-stage `selectSkills()` and eager full `SKILL.md` dumping to two-level domain/pack → skill progressive disclosure)
  - `packages/core/src/schemas/index.ts` and future multi-turn CLI/gateway tool loop (`packages/cli/src/commands/*`, `packages/gateway/src/server-complete.ts`) (Gap #1: on-demand tool/MCP discovery once bounded tool calling is added)

---

### ToolGen (`Reason-Wang/ToolGen`)

- **URL:** https://github.com/Reason-Wang/ToolGen
- **Category:** `progressive-disclosure`
- **SPDX License:** `NONE` (no `LICENSE` file in repository; GitHub API returns `null`)
- **Primary Language:** Python (PyTorch `2.4.1`, DeepSpeed, HuggingFace `transformers`, `peft`, `faiss_cpu`)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Unlicensed academic PyTorch/DeepSpeed training pipeline (`--add_virtual_tokens True`) that fine-tunes open-weight LLM checkpoints on 47k RapidAPI tool tokens; incompatible with API-backed gateway models (`anthropic`/`openai`/`vertex`/`bedrock`) and offers no transferable stateless CI harness pattern.

---

### ToolRAG (`antl3x/ToolRAG`)

- **URL:** https://github.com/antl3x/ToolRAG
- **Category:** `progressive-disclosure`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** TypeScript (`@antl3x/toolrag@0.0.2-beta.2`, ESM)
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Fails ADOPT hard gates due to native binary deps (`sqlite3`, `sqlite-vec`, `@libsql/client`), direct runner-side `openai`/`@google-cloud/vertexai` SDKs, `zod@^3.24.2`, zero tests (`"No tests yet"`), and unmaintained `0.0.2-beta.2` status (last pushed `2025-03-29`); naive flat vector lookup is strictly dominated by `MCP-Zero` and `context-mode` for ABSORB.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
|---|---|---|---|---|
| Headroom | `headroomlabs-ai/headroom` | `progressive-disclosure` | `ABSORB` | Clean-room port `LogCompressor`, `DiffCompressor`, `SmartCrusher`, CCR pointers, and detector-only `CacheAligner` instead of adding a Python/Rust proxy sidecar. |
| context-mode | `mksglu/context-mode` | `progressive-disclosure` | `ABSORB` | `Elastic-2.0` blocks ADOPT, but post-tool BM25 chunk-replace, ADR-0009 budgeted-greedy compaction + RRF, shell AST policy gate, ADR-0021 cache safety, and `killTree` directly close Gaps #1/#3/#4/#5/#8. |
| awesome-cursorrules | `PatrickJS/awesome-cursorrules` | `progressive-disclosure` | `REJECT` | Static Cursor IDE `.mdc` prompt collection (`CC0-1.0`) with no harness runtime; redundant with bundled `ecc-universal@2.2.3` rules and BM25F skill routing. |
| agents.md | `agentsmd/agents.md` | `progressive-disclosure` | `ABSORB` | Adopt the open directory-proximity `AGENTS.md` precedence resolver in `ecc-asset-loader.ts` (currently ignored in `NON_RULE_FILENAMES`) so agents read target-repo build/test/PR rules on demand. |
| MCP-Zero | `xfey/MCP-Zero` | `progressive-disclosure` | `ABSORB` | Adapt its active `<tool_assistant>` request protocol and two-stage domain→tool scoring (`(s*t)*max(s,t)`) onto local BM25F/hybrid routing for progressive skill and MCP discovery. |
| ToolGen | `Reason-Wang/ToolGen` | `progressive-disclosure` | `REJECT` | Unlicensed PyTorch/DeepSpeed LLM weight fine-tuning research (`--add_virtual_tokens`) unusable with API-backed gateway models. |
| ToolRAG | `antl3x/ToolRAG` | `progressive-disclosure` | `REJECT` | Stale `0.0.2-beta.2` prototype with native `sqlite3`/`sqlite-vec`/`@libsql/client` bindings, runner-side OpenAI/Vertex SDKs, zero tests, and naive flat vector search. |
