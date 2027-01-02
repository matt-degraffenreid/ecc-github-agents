# Audit Results — Batch 04: Coding Harness Configs and SDKs

- **Batch ID:** `04-coding-harness-configs`
- **Category:** `coding-harness-configs` — Coding harness configs and SDKs
- **Project Count:** `20`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 14 | REJECT: 6`
- **Baseline:** `.audit/repo-profile.md` (`ecc-github-agents` v0.1.0, TypeScript 5.9.3 / Node >=22 pure ESM, Apache-2.0, zero native deps / `ignore-scripts=true`, OIDC zero-key gateway, Three-Plane Isolation)

> **Why `ADOPT: 0` in Batch 04:** Every repo in this category is either a Markdown skill pack for interactive IDE/CLI hosts, a Python/Java/Bun runtime, a non-OSI or unlicensed repo, or a Node package that fails our hard dependency gates (e.g., `open-gsd/gsd-core` requires Node >=24 CJS and `@anthropic-ai/claude-agent-sdk`; `garrytan/gstack` requires Bun >=1.4.2 + native `sharp`/`playwright`; `looptroop-ai/LoopTroop` requires Node >=24.21 + OpenCode `--dangerously-skip-permissions`; `aiming-lab/AutoHarness`'s `packages/agentlint-js` v0.1.0 pins `zod ^3.23.0` conflicting with our `zod@4.6.7`). However, **14 projects** yield high-leverage, verified **ABSORB** mechanisms mapped directly to Gaps 1–8.

---

### superpowers (`obra/superpowers`)
- **URL:** https://github.com/obra/superpowers
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Shell`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive multi-IDE Markdown skill pack whose TDD/review workflows duplicate our bundled `ecc-universal@2.2.3` assets and whose only hook (`hooks/hooks.json` -> `hooks/session-start`) merely re-injects bootstrap prose without execution isolation, persistence, or tool-call gating.

---

### Anthropic Skills (`anthropics/skills`)
- **URL:** https://github.com/anthropics/skills
- **Category:** `coding-harness-configs`
- **SPDX License:** `None` (no root `LICENSE`; mixed per-folder `LICENSE.txt` — e.g., `skills/skill-creator/LICENSE.txt` is `Apache-2.0`, while `skills/docx/LICENSE.txt` is proprietary Anthropic source-available terms; clean-room spec/schema absorption only)
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three-tier progressive-disclosure `SKILL.md` packaging contract (lightweight YAML frontmatter `name`/`description` index loaded at discovery, core `SKILL.md` instructions loaded only on trigger, and heavy `scripts/`/`references/`/`assets/` loaded on demand) combined with `skill-creator`'s per-skill `evals.json` behavioral expectations schema (prompt + `expectations[]` graded against execution transcripts).
- **Where to look:** `spec/agent-skills-spec.md`, `template/SKILL.md`, `skills/skill-creator/SKILL.md`
- **Target module/layer in our repo:** `packages/core/src/routing/bm25-router.ts` and `packages/cli/src/assets/ecc-asset-loader.ts` (closes Gap 4 where `bm25-router.ts` eagerly dumps whole `<=64 KB` `SKILL.md` files into context, and seeds Gap 7 skill behavioral eval schemas).

---

### GStack (`garrytan/gstack`)
- **URL:** https://github.com/garrytan/gstack
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript` (requires `bun >= 1.4.2` and native `sharp`, `playwright`, `@ngrok/ngrok`, `@anthropic-ai/sdk` — ineligible for `ADOPT`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two-tier (`HIGH` deny / `MEDIUM` ask) destructive shell-command PreToolUse guard with AWK shell-word/commit-message/search-pattern masking so regex safety rules do not false-positive on strings inside commit messages or grep patterns, paired with a directory-scoped edit boundary guard (`freeze`) and per-repo persistent learnings storage (`learn`) that feeds back into subsequent runs.
- **Where to look:** `careful/bin/check-careful.sh`, `careful/bin/mask-commit-message.awk`, `careful/bin/mask-search-pattern.awk`, `careful/bin/shell-words.awk`, `freeze/bin/check-freeze.sh`, `learn/SKILL.md`
- **Target module/layer in our repo:** `packages/core/src/security/workflow-shell.ts`, `packages/core/src/security/path-guard.ts`, and `packages/cli/src/commands/memory-compact.ts` (closes Gap 8 pre-tool command/edit guards and Gap 3 per-repo learning consumption).

---

### addyosmani/agent-skills (`addyosmani/agent-skills`)
- **URL:** https://github.com/addyosmani/agent-skills
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `JavaScript` (no root `package.json`; skill pack — ineligible for `ADOPT`)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Zero-dependency Node.js two-tier skill evaluation runner: Tier 2 deterministic CI-safe routing evals using stemmed TF-IDF over skill descriptions with positive top-k ranking, negative non-rank-1 checks, pairwise cosine-similarity routing-collision detection, and a `--min-rank1` regression ratchet; plus Tier 3 headless behavioral grading over `evals/cases/*.json` fixtures.
- **Where to look:** `scripts/run-evals.js`, `evals/README.md`, `scripts/lib/skill-lint.js`, `evals/cases/code-review-and-quality.json`
- **Target module/layer in our repo:** `packages/core/src/routing/bm25-router.ts` and `packages/core/test/` (closes Gap 4 lexical routing fragility and Gap 7 zero deterministic routing/prompt evals in CI).

---

### oh-my-openagent (`code-yeongyu/oh-my-openagent`)
- **URL:** https://github.com/code-yeongyu/oh-my-openagent
- **Category:** `coding-harness-configs`
- **SPDX License:** `NOASSERTION` (`LICENSE.md` is Sustainable Use License `SUL-1.0`, non-OSI source-available; also uses `postinstall.mjs`, Bun, and Rust crates — strictly `ADOPT`-incompatible; clean-room architectural absorption only)
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Content-hashed line-addressed editing (`Hashline`): format read lines as `LINE#HASH|content` using a compact deterministic per-line content hash (2-char alphabet over `xxhash32` with line-number seeding for whitespace/punctuation-only lines) and fail closed (`HashlineMismatchError`) whenever a proposed `replace`/`append`/`prepend` edit references a stale hash, with edit normalization, deduplication, and bottom-up ordering.
- **Where to look:** `packages/hashline-core/AGENTS.md`, `packages/hashline-core/src/hash-computation.ts`, `packages/hashline-core/src/validation.ts`, `packages/hashline-core/src/edit-operations.ts`, `packages/hashline-core/src/edit-ordering.ts`
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` (`ProposedFileEditSchema`) and `packages/cli/src/commands/{tdd-red,tdd-green,build-fix}.ts` (closes Gap 1 by replacing brittle whole-file JSON overwrites with verified, minimal line-anchored edits).

---

### awesome-claude-code (`hesreallyhim/awesome-claude-code`)
- **URL:** https://github.com/hesreallyhim/awesome-claude-code
- **Category:** `coding-harness-configs`
- **SPDX License:** `NOASSERTION` (`LICENSE` is Creative Commons `CC-BY-NC-ND-4.0`, non-OSI)
- **Primary Language:** `Python`
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Static community link directory under non-OSI `CC-BY-NC-ND-4.0` with no runtime, hooks, memory layer, or transferable harness code.

---

### wshobson/agents (`wshobson/agents`)
- **URL:** https://github.com/wshobson/agents
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Cross-IDE Markdown plugin/agent marketplace redundant with our bundled `ecc-universal@2.2.3` assets, relying on Python-only IDE generators (`tools/generate.py`) and self-described experimental, unvalidated LLM-judge/Monte Carlo layers (`docs/plugin-eval.md`).

---

### planning-with-files (`OthmanAdi/planning-with-files`)
- **URL:** https://github.com/OthmanAdi/planning-with-files
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cryptographic plan-file tamper attestation (`attest-plan.sh` locks `task_plan.md` to a SHA-256 digest and injection hooks refuse to load diverged plans, emitting `[PLAN TAMPERED]`) combined with durable file-backed planning state (`task_plan.md`, `findings.md`, `progress.md`), session catchup after context resets/compaction, and a deterministic phase-completion Stop gate.
- **Where to look:** `scripts/attest-plan.sh`, `scripts/inject-plan.py`, `scripts/session-catchup.py`, `scripts/check-complete.sh`, `hooks/hooks.json`
- **Target module/layer in our repo:** `packages/core/src/state/pipeline-state.ts`, `packages/cli/src/commands/{plan,tdd-red,tdd-green}.ts`, and `.github/workflows/reusable-agent-tdd.yml` (closes Gap 3 durable checkpointing/resume after exit-2 `ContextGateExceededError` or `402`, while extending our Gate 1 `planSha256` verification to prompt re-injection).

---

### SWE-agent (`SWE-agent/SWE-agent`)
- **URL:** https://github.com/SWE-agent/SWE-agent
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Stateful Agent-Computer Interface (ACI) `str_replace_editor` (windowed `view` with `cat -n` line numbers, unique-match `str_replace`, `undo_edit`, and `<response clipped>` truncation) paired with composable `AbstractHistoryProcessor` transforms that elide aged tool observations and manage prompt cache breakpoints across turns without dropping structural conversation invariants.
- **Where to look:** `tools/edit_anthropic/config.yaml`, `tools/edit_anthropic/bin/str_replace_editor`, `sweagent/agent/history_processors.py`, `docs/reference/history_processor_config.md`
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts` and `packages/cli/src/commands/{tdd-red,tdd-green,build-fix}.ts` (closes Gap 1 whole-file overwrites, Gap 2 blind write context, and Gap 4 coarse whole-segment dropping in `ContextGate`).

---

### get-shit-done (`open-gsd/gsd-core`)
- **URL:** https://github.com/open-gsd/gsd-core
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `JavaScript` (CJS package requiring `node >= 24.0.0` and `@anthropic-ai/claude-agent-sdk` — ineligible for `ADOPT`)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Zero-dependency Node.js lifecycle security and context-budget hook suite: (1) PostToolUse regex/heuristic prompt-injection ingestion scanner (`gsd-read-injection-scanner.js`) flagging poisoned external/repo content before compaction merges it into trusted context; (2) PreToolUse secret-read guard (`gsd-secret-read-guard.js`) blocking `.env`/`.secrets` reads across Read, Grep, and Bash including `$()`, backticks, and `git show <ref>:<path>`; (3) read-before-edit guard (`gsd-read-guard.js`) preventing blind overwrite loops; and (4) dual-threshold context monitor (`gsd-context-monitor.js`: 35% warning / 25% critical remaining budget).
- **Where to look:** `hooks/gsd-read-injection-scanner.js`, `hooks/gsd-secret-read-guard.js`, `hooks/gsd-read-guard.js`, `hooks/gsd-prompt-guard.js`, `hooks/gsd-context-monitor.js`
- **Target module/layer in our repo:** `packages/core/src/security/secret-redactor.ts`, `packages/core/src/security/path-guard.ts`, `packages/cli/src/context/context-gate.ts`, and `packages/cli/src/assets/ecc-asset-loader.ts` (closes Gap 1 unused hooks, Gap 4 context-budget signaling, and Gap 8 runtime prompt-injection & pre-tool secret-read defenses).

---

### Claude Agent SDK (`anthropics/claude-agent-sdk-python`)
- **URL:** https://github.com/anthropics/claude-agent-sdk-python
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python` (bundles the proprietary Claude Code CLI binary and requires Anthropic auth — violates pure-JS, zero-native, and zero-key OIDC gateway invariants; ineligible for `ADOPT`)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Strongly typed PreToolUse/PostToolUse/PreCompact hook protocol (`PreToolUseHookInput` -> `PreToolUseHookSpecificOutput` returning `permissionDecision: "allow" | "deny" | "ask" | "defer"`, `permissionDecisionReason`, and optional rewritten `updatedInput`, matched via `HookMatcher` and emitted as structured `HookEventMessage` records) alongside declarative `SandboxSettings` and resumable session-store conformance tests.
- **Where to look:** `src/claude_agent_sdk/types.py`, `examples/hooks.py`, `src/claude_agent_sdk/_internal/permissions.py`, `src/claude_agent_sdk/testing/session_store_conformance.py`
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts`, `packages/cli/src/assets/ecc-asset-loader.ts`, and `packages/cli/src/client/gateway-client.ts` (closes Gap 1 by giving our currently unexecuted bundled `ecc-universal` `hooks/` a typed pure-TS execution contract, and informs Gap 8 pre/post-tool policy decisions).

---

### agents-cli (`google/agents-cli`)
- **URL:** https://github.com/google/agents-cli
- **Category:** `coding-harness-configs`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python CLI and Gemini ADK skill pack whose evaluation pipeline (`docs/src/guide/evaluation.md`) delegates grading to Google Cloud's GenAI Eval SDK / Vertex Agent Engine, conflicting with our provider-agnostic, zero-key Node 22 CI runner.

---

### Ouroboros (Q00) (`Q00/ouroboros`)
- **URL:** https://github.com/Q00/ouroboros
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python` (plus Rust TUI/GUI crates; multi-runtime Agent OS — ineligible for `ADOPT`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Strict **Execution vs. Evaluation Separation & Mechanical-Only Acceptance Authority**: Stage 1 executed mechanical checks are the sole authority able to grant pass (`MechanicalResult.has_executed_evidence`), while Stage 2/3 LLM evaluators can only withhold/veto (including an explicit reward-hacking veto and reviewer-independence check, never overriding a mechanical failure); worker contracts omit sealed verify assertions, and an event-sourced lineage log preserves run state across restarts.
- **Where to look:** `docs/guides/execution-vs-evaluation.md`, `docs/guides/evaluation-pipeline.md`, `src/ouroboros/evaluation/pipeline.py`, `src/ouroboros/evaluation/executed_evidence.py`, `src/ouroboros/evaluation/reviewer_independence.py`, `src/ouroboros/events/lineage.py`
- **Target module/layer in our repo:** `packages/cli/src/commands/verify-findings.ts`, `actions/red-proof-gate/red-proof.mjs`, and `packages/core/src/state/pipeline-state.ts` (closes Gap 3 restartable lineage, Gap 7 structured multi-stage evaluation, and hardens our fail-closed anti-green-fake gate).

---

### skillhub (`iflytek/skillhub`)
- **URL:** https://github.com/iflytek/skillhub
- **Category:** `coding-harness-configs`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Java`
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Self-hosted enterprise Java/Spring Boot + PostgreSQL + Redis skill package registry; wrong ecosystem and unnecessary server infrastructure for a deterministic CI pipeline that bundles pinned `ecc-universal@2.2.3` assets.

---

### Meta-Harness (`stanford-iris-lab/meta-harness`)
- **URL:** https://github.com/stanford-iris-lab/meta-harness
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Trace-driven offline harness evaluation contract (`{"score": float, "passed": int, "total": int, "traces": list[dict]}`) with strict separation of held-out evaluation tasks outside the agent workspace, paired with an outer-loop controller that inspects raw on-disk execution traces (not just aggregate scores) to diagnose prompt/retrieval/context harness failures.
- **Where to look:** `template/evaluate.py`, `experimental/harbor_meta_harness/controller.py`, `experimental/harbor_meta_harness/agents/meta_harness.py`, `experimental/harbor_meta_harness/suites/humanevalfix-lite.toml`
- **Target module/layer in our repo:** New offline eval harness under `packages/cli/test/` (or `evals/`) exercising `packages/cli/src/commands/{plan,review-dimension,verify-findings,tdd-green}.ts` against `packages/gateway/src/ledger/jsonl-ledger.ts` traces (closes Gap 7 zero prompt/review/coding eval harness).

---

### AI-Driven Dev (`ai-driven-dev/framework`)
- **URL:** https://github.com/ai-driven-dev/framework
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive multi-IDE plugin/skill marketplace (`9 plugins · 58 skills · 4 agents`) redundant with our bundled `ecc-universal@2.2.3`, whose only code hook (`.claude/hooks/check-written-file.js`) is a trivial local Biome check already superseded by our static gates and stronger hook architectures in this batch.

---

### RepoMaster (`QuantaAlpha/RepoMaster`)
- **URL:** https://github.com/QuantaAlpha/RepoMaster
- **Category:** `coding-harness-configs`
- **SPDX License:** `None` (no `LICENSE` file in repository despite an unlinked MIT badge in `README.md`; Python/AutoGen/Streamlit stack — strictly `ADOPT`-incompatible; clean-room architectural absorption only)
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Static AST code-tree construction (`tree_code.py`) coupled with a multi-factor `ImportanceAnalyzer` scoring modules/classes/functions by function-call graph centrality, code complexity, and git commit history to build a token-budgeted hierarchical repository map (and summarizing/restarting conversation history at a token ceiling) instead of enumerating flat file paths.
- **Where to look:** `src/core/tree_code.py`, `src/core/importance_analyzer.py`, `src/core/repo_summary.py`, `src/core/agent_code_explore.py`
- **Target module/layer in our repo:** `packages/cli/src/commands/plan.ts`, `packages/core/src/routing/stack-detect.ts`, and `packages/cli/src/context/context-gate.ts` (closes Gap 1/2/4 where `plan.ts` scans `<=200` flat paths and `ContextGate` lacks AST repo maps and threshold-triggered summarization).

---

### AutoHarness (`aiming-lab/AutoHarness`)
- **URL:** https://github.com/aiming-lab/AutoHarness
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `Python` (also includes experimental TS port `packages/agentlint-js` v0.1.0, which pins `zod ^3.23.0` conflicting with our `zod@4.6.7` and omits the Python engine's compaction/recovery modules — `ABSORB` rather than `ADOPT`)
- **Tier:** `super simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three directly transferable mechanisms: (1) staged Tool Governance Pipeline (`Parse/Validate -> Risk Classify -> PreToolUse Hooks -> Permission Decision -> Execute -> PostToolUse Output Sanitize -> Audit`) with sub-5ms compiled regex risk tiers across `bash`, `file_write`, `file_read`, and `secrets_in_content`; (2) `microcompact.py` tool-result compaction that clears aged results from compactable tools (`bash`, `read_file`, `grep`, `glob`) while preserving `tool_use_id` message integrity; and (3) `recovery.py` max-output-token truncation retry (`<=3`) and retryable HTTP backoff (`408/429/5xx`).
- **Where to look:** `packages/agentlint-js/src/pipeline.ts`, `packages/agentlint-js/src/risk.ts`, `packages/agentlint-js/src/rules/builtin.ts`, `autoharness/core/pipeline.py`, `autoharness/context/microcompact.py`, `autoharness/context/recovery.py`
- **Target module/layer in our repo:** `packages/core/src/security/`, `packages/cli/src/context/context-gate.ts`, and `packages/cli/src/client/gateway-client.ts` (closes Gap 1 tool governance, Gap 4 tool-result compaction, and Gap 8 pre/post-tool policy & risk engine using our existing `zod@4.6.7` + `js-yaml@4.3.3`).

---

### LoopTroop (`looptroop-ai/LoopTroop`)
- **URL:** https://github.com/looptroop-ai/LoopTroop
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript` (requires `node >= 24.21.0`, wraps OpenCode in `--dangerously-skip-permissions` with a local Hono/Vite GUI — ineligible for `ADOPT`)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Scoped-Bead Fresh-Context Retry & Per-Bead Execution Checkpointing**: decompose execution into dependency-ordered atomic beads where each turn only loads the active bead, its target file, and its test file; persist per-bead checkpoint metadata (`beadId`, `iteration`, `beadStartCommit`, timestamps) so retries discard the polluted conversation context and restart cleanly from `beadStartCommit` with only compact carried-forward failure notes.
- **Where to look:** `server/phases/execution/checkpoint.ts`, `server/phases/execution/executor.ts`, `server/phases/beads/dependencyGraph.ts`, `server/phases/beads/recoveryOrder.ts`
- **Target module/layer in our repo:** `packages/core/src/state/pipeline-state.ts`, `packages/cli/src/commands/{tdd-green,build-fix}.ts`, and `.github/workflows/reusable-agent-tdd.yml` (closes Gap 2 blind/stale self-heal retries and Gap 3 per-step resumable checkpointing).

---

### pmstack (`RyanAlberts/pmstack`)
- **URL:** https://github.com/RyanAlberts/pmstack
- **Category:** `coding-harness-configs`
- **SPDX License:** `MIT`
- **Primary Language:** `JavaScript` (no root `package.json`; PM-focused Claude Code skill bundle — ineligible for `ADOPT`)
- **Tier:** `super simple`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Pure, zero-dependency ESM trace policy and output-grounding verifier (`toolcalls.mjs`): deterministic `evaluatePolicy` enforcing `onlyListedTools` and `verify-first` tool-ordering invariants on normalized JSONL execution traces, plus `groundedValues` and `successAfterError` checks that automatically flag responses claiming success or citing ungrounded values after a tool call returned an error.
- **Where to look:** `docs/studio/lib/toolcalls.mjs`, `docs/studio/lib/checks.mjs`, `templates/tool-calls/policy-starter.json`, `bin/pmstack.mjs`
- **Target module/layer in our repo:** `packages/core/src/review/dedup-verdict.ts`, `packages/cli/src/commands/verify-findings.ts`, and `packages/gateway/src/ledger/jsonl-ledger.ts` (closes Gap 7 deterministic trace-level eval checks and Gap 8 post-tool hallucinated-success / policy-ordering verification).

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
|---|---|---|---|---|
| superpowers | `obra/superpowers` | `coding-harness-configs` | `REJECT` | Interactive IDE Markdown skill pack duplicating bundled `ecc-universal@2.2.3` with only a session-start prose hook. |
| Anthropic Skills | `anthropics/skills` | `coding-harness-configs` | `ABSORB` | Clean-room absorb 3-tier progressive-disclosure `SKILL.md` spec and `evals.json` expectations schema for `bm25-router.ts` (mixed/proprietary folder licenses block ADOPT). |
| GStack | `garrytan/gstack` | `coding-harness-configs` | `ABSORB` | Absorb AWK-masked two-tier destructive-command guard (`check-careful.sh`), directory edit `freeze`, and per-repo learnings (Bun + native deps block ADOPT). |
| addyosmani/agent-skills | `addyosmani/agent-skills` | `coding-harness-configs` | `ABSORB` | Absorb zero-dep Node Tier-2 deterministic skill routing/collision evals and `--min-rank1` CI ratchet (`scripts/run-evals.js`) for `bm25-router.ts`. |
| oh-my-openagent | `code-yeongyu/oh-my-openagent` | `coding-harness-configs` | `ABSORB` | Clean-room absorb `LINE#HASH` content-hashed line-edit validation (`packages/hashline-core`) to replace whole-file JSON overwrites (`SUL-1.0` blocks ADOPT). |
| awesome-claude-code | `hesreallyhim/awesome-claude-code` | `coding-harness-configs` | `REJECT` | Static curated link list under non-OSI `CC-BY-NC-ND-4.0` with no runtime or transferable harness code. |
| wshobson/agents | `wshobson/agents` | `coding-harness-configs` | `REJECT` | Cross-IDE Markdown marketplace redundant with bundled `ecc-universal@2.2.3`, using Python generators and unvalidated experimental judge layers. |
| planning-with-files | `OthmanAdi/planning-with-files` | `coding-harness-configs` | `ABSORB` | Absorb SHA-256 plan-attestation tamper guard (`attest-plan.sh`) and durable file-based checkpoint catchup (`session-catchup.py`) for `pipeline-state.ts`. |
| SWE-agent | `SWE-agent/SWE-agent` | `coding-harness-configs` | `ABSORB` | Absorb stateful ACI `str_replace_editor` and composable `AbstractHistoryProcessor` observation elision (`history_processors.py`) for `context-gate.ts` and write commands. |
| get-shit-done | `open-gsd/gsd-core` | `coding-harness-configs` | `ABSORB` | Absorb Node.js runtime hooks (`gsd-read-injection-scanner.js`, `gsd-secret-read-guard.js`, `gsd-read-guard.js`, `gsd-context-monitor.js`) into `packages/{core,cli}` (Node >=24 CJS + SDK binary block ADOPT). |
| Claude Agent SDK | `anthropics/claude-agent-sdk-python` | `coding-harness-configs` | `ABSORB` | Absorb typed `PreToolUse` hook decision contract (`allow` / `deny` / `ask` / `defer` + `updatedInput`) and `SandboxSettings` schema (`types.py`) for executing bundled `ecc-universal` hooks (Python + bundled CLI binary block ADOPT). |
| agents-cli | `google/agents-cli` | `coding-harness-configs` | `REJECT` | Python ADK CLI/skill pack delegating evaluation to Google Cloud's Vertex/GenAI Eval SDK, conflicting with our provider-agnostic zero-key CI pipeline. |
| Ouroboros (Q00) | `Q00/ouroboros` | `coding-harness-configs` | `ABSORB` | Absorb Execution-vs-Evaluation separation, mechanical-only acceptance authority (`has_executed_evidence`), LLM veto-only judging, and event-sourced lineage. |
| skillhub | `iflytek/skillhub` | `coding-harness-configs` | `REJECT` | Enterprise Java/Spring Boot + Postgres + Redis skill registry; wrong stack and unnecessary server infra for repo-bundled CI assets. |
| Meta-Harness | `stanford-iris-lab/meta-harness` | `coding-harness-configs` | `ABSORB` | Absorb uniform offline harness evaluator contract (`template/evaluate.py`) and raw on-disk trace-driven diagnosis loop (`controller.py`) to build CI evals. |
| AI-Driven Dev | `ai-driven-dev/framework` | `coding-harness-configs` | `REJECT` | Interactive multi-IDE skill/plugin marketplace redundant with bundled `ecc-universal@2.2.3`; lone Biome hook adds nothing over existing static gates. |
| RepoMaster | `QuantaAlpha/RepoMaster` | `coding-harness-configs` | `ABSORB` | Clean-room absorb AST code-tree + call-graph `ImportanceAnalyzer` repo-mapping (`tree_code.py`, `importance_analyzer.py`) to replace flat `<=200`-path scans (unlicensed/Python blocks ADOPT). |
| AutoHarness | `aiming-lab/AutoHarness` | `coding-harness-configs` | `ABSORB` | Absorb 8/14-step regex risk/hook tool governance pipeline (`agentlint-js/src/pipeline.ts`), `microcompact.py` tool-result clearing, and `recovery.py` retry logic (`zod ^3.23.0` conflict blocks ADOPT). |
| LoopTroop | `looptroop-ai/LoopTroop` | `coding-harness-configs` | `ABSORB` | Absorb scoped-bead fresh-context retry and `beadStartCommit` checkpointing (`server/phases/execution/checkpoint.ts`) for `tdd-green.ts` and `build-fix.ts` (Node >=24.21 + OpenCode skip-permissions block ADOPT). |
| pmstack | `RyanAlberts/pmstack` | `coding-harness-configs` | `ABSORB` | Absorb zero-dep ESM trace policy (`onlyListedTools`, `verify-first`) and hallucinated-success output-grounding checks (`toolcalls.mjs`: `groundedValues`, `successAfterError`). |
