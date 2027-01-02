# Audit Results — Batch `05-personal-agent-runtimes`

- **Batch ID:** `05-personal-agent-runtimes`
- **Category:** `personal-agent-runtimes` — Personal agent runtimes
- **Project Count:** `14`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 8 | REJECT: 6`
- **Audit Note:** None of the 14 personal-assistant runtimes qualify for `ADOPT`: the JS/TS suites (`openclaw`, `qm`, `talon`, `eliza`, `anything-llm`) violate our pure-JS / zero-install-script / Node 22 minimal-surface gates (requiring `preinstall`/`postinstall` scripts, Node `>=24`/`>=26`, native Rust/Zig/NAPI bindings, or full web/desktop/chat stacks), while the remaining 9 projects are Python personal-assistant suites (including `AGPL-3.0`-licensed `khoj`). Eight repos yield high-value, code-verified `ABSORB` patterns that directly address `ecc-github-agents`'s Verified Empirical Gaps (#1, #3, #4, #5, #6, #7, #8).

---

### OpenClaw (`openclaw/openclaw`)
- **URL:** https://github.com/openclaw/openclaw
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** TypeScript (verified via GitHub API)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three directly transferable TypeScript harness mechanisms (too massive to adopt due to `preinstall`/`postinstall` scripts and multi-channel/mobile product suite):
  1. **Untrusted External-Content Framing & Special-Token Stripping:** Wraps untrusted inputs (webhooks, external APIs, PR/issue bodies) in explicit data-only boundary markers (`EXTERNAL_UNTRUSTED_CONTENT` / `END_EXTERNAL_UNTRUSTED_CONTENT`) with an authority-stripping warning and scrubs LLM control tokens (`<|im_start|>`, `<|endoftext|>`, `<|start_header_id|>`, etc.) before prompt assembly (closes Gap #8).
  2. **Pre-Tool Interception Hooks & Turn Tainting:** Typed plugin lifecycle hooks (`before_tool_call`) can return `block: true`, rewritten parameters, or approval requirements alongside turn-level taint propagation, providing a blueprint for activating our unused bundled `ecc-universal` `hooks/` (closes Gaps #1 & #8).
  3. **Ordered Multi-Provider Failover & Background Compaction Checkpoints:** Structured failover progression (retry same model -> alternate auth profile -> fallback model chain with per-model cooldowns) plus background compaction checkpointing and session-scoped `memory forget` provenance tracking (closes Gaps #3, #4, #6).
- **Where to look:** `src/security/external-content.ts`, `src/security/external-content-source.ts`, `docs/plugins/hooks.md`, `src/plugins/hook-before-tool-call-result.ts`, `src/plugins/hook-turn-taint.ts`, `docs/concepts/model-failover.md`, `docs/concepts/compaction.md`, `docs/concepts/memory-provenance.md`
- **Target module/layer in our repo:** `packages/core/src/security/` (new untrusted-content sanitizer alongside `unicode-safety.ts`), `packages/cli/src/assets/ecc-asset-loader.ts` (executing bundled `hooks/`), `packages/cli/src/context/context-gate.ts`, `packages/cli/src/commands/memory-compact.ts`, and `packages/gateway/src/providers/index.ts`

---

### Hermes (`NousResearch/hermes-agent`)
- **URL:** https://github.com/NousResearch/hermes-agent
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (GitHub API reports `NOASSERTION` due to an appended `Third-Party Credentials and Fork Notice` prohibiting reuse of Nous Research's Google Cloud OAuth Client ID; the software source code itself is explicitly MIT-licensed in `LICENSE`)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two clean, CI-transferable infrastructure mechanisms (Python personal agent runtime, so not ADOPT):
  1. **Transparent Out-of-Band Shadow-Git Checkpointing:** Before file-mutating tool operations, snapshots the working tree into a separate bare shadow git store (`refs/hermes/<hash16>`, per-project git index, hidden from the LLM) enabling atomic rollback to any turn without ever exposing `.git` writable to the agent container (closes Gap #3 while preserving our `.git` containment invariant).
  2. **Head/Tail-Protected Iterative Context Compaction:** First prunes stale tool outputs and already-consumed skills to compact markers, then uses an auxiliary model to summarize middle turns while protecting head instructions, tail turns, and prompt-cache prefix boundaries—far cleaner than dropping whole segments on `bytes/4` estimation (closes Gap #4).
- **Where to look:** `agent/checkpoints/manager.py`, `agent/compaction/context_compressor.py`, `agent/compaction/stubs.py`, `agent/prompt_cache_boundary.py`, `agent/tool_guardrails.py`
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts`, `packages/cli/src/commands/tdd-red.ts`, `packages/cli/src/commands/tdd-green.ts`, `packages/cli/src/commands/build-fix.ts`, and `.github/workflows/reusable-agent-tdd.yml`

---

### AnythingLLM (`Mintplex-Labs/anything-llm`)
- **URL:** https://github.com/Mintplex-Labs/anything-llm
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** JavaScript (verified via GitHub API; catalog tagged `typescript`)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Multi-user desktop/web/browser-extension "AI second brain" RAG product suite (`server/`, `collector/`, `frontend/`, bundled vector DB) built for interactive document chat with no CI-native headless harness, sandboxing, or security pattern worth extracting over stronger candidates in this batch.

---

### nanobot (`HKUDS/nanobot`)
- **URL:** https://github.com/HKUDS/nanobot
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Lightweight Python multi-channel chat daemon (`Telegram`/`Discord`/WebUI) whose `docker-compose.bwrap.yml` requires `cap_add: [SYS_ADMIN]` plus unconfined AppArmor/seccomp (violating our container hardening), while its hook/memory/compaction primitives are superseded by sibling `HKUDS/OpenHarness`.

---

### CowAgent (`zhayujie/CowAgent`)
- **URL:** https://github.com/zhayujie/CowAgent
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Despite being a Python multi-channel chat assistant (formerly `chatgpt-on-wechat`), two concrete security and evaluation components are worth extracting:
  1. **Fail-Closed POSIX Shell Lexer for Pre-Exec Policies:** Masks quoted structural metacharacters (`<>&|;()\n{}`) with private-use code points, recursively extracts `$(...)` command substitutions so nested commands are classified independently, and returns `None` (fail-closed) whenever shell syntax cannot be parsed statically (closes Gap #8).
  2. **Product-Driven Security & Memory Eval Harnesses:** Runs real permission-gate, sandbox, and memory-retrieval code (zero mocked re-implementations) against prompt-injection (`AgentDojo`), privilege-escalation (`privesc`), and longitudinal memory benchmarks (closes Gap #7).
- **Where to look:** `agent/permission/shell_syntax.py`, `agent/permission/policy.py`, `agent/security/external_content.py`, `eval/README.md`, `eval/agentdojo/run.py`, `eval/privesc/harness.py`, `eval/privesc/cases.py`
- **Target module/layer in our repo:** `packages/core/src/security/` (pre-exec command validator alongside `config-protection.ts`) and a new headless security/eval suite under `packages/cli/test/` or `scripts/`

---

### Khoj (`khoj-ai/khoj`)
- **URL:** https://github.com/khoj-ai/khoj
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `AGPL-3.0` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** `AGPL-3.0` (ADOPT-incompatible) Python "AI second brain" RAG server and multi-client suite (Obsidian, Emacs, WhatsApp) with zero tool lifecycle hooks and only thin delegation to external sandboxes (Terrarium/E2B).

---

### OpenJarvis (`open-jarvis/OpenJarvis`)
- **URL:** https://github.com/open-jarvis/OpenJarvis
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Python on-device/Ollama personal AI suite (not ADOPT), with two clean, directly transferable security and evaluation designs:
  1. **Immutable Taint-Tracking Information-Flow Control & Injection Scanner:** Attaches composable `TaintSet` labels (`PII`, `SECRET`, `USER_PRIVATE`, `EXTERNAL`) to data flowing through tool chains and enforces per-tool sink policies forbidding tainted data (e.g., `EXTERNAL` untrusted PR/issue content or `SECRET` values) from reaching sensitive sinks, paired with severity-tiered (`LOW`–`CRITICAL`) regex prompt-injection detection (closes Gap #8).
  2. **Multi-Condition Skill-Effectiveness Benchmark Runner:** Evaluates `no_skills` vs. `skills_on` vs. optimized skills across `N` seeds and `M` tasks while recording accuracy alongside latency and dollar/efficiency telemetry—a concrete template for verifying whether our BM25-routed `ecc-universal` skills actually improve CI review/TDD outcomes (closes Gap #7).
- **Where to look:** `src/openjarvis/security/taint.py`, `src/openjarvis/security/injection_scanner.py`, `src/openjarvis/security/credential_stripper.py`, `src/openjarvis/evals/skill_benchmark.py`, `src/openjarvis/traces/collector.py`
- **Target module/layer in our repo:** `packages/core/src/security/` (new taint/injection guards), `packages/gateway/src/server-complete.ts`, and `packages/core/src/routing/bm25-router.ts` (skill-routing benchmark harness)

---

### Agent Zero (`agent0ai/agent-zero`)
- **URL:** https://github.com/agent0ai/agent-zero
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (GitHub API reports `NOASSERTION` due to `Contact:`/`Repository:` lines in the copyright header; body text in `LICENSE` is standard MIT)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python interactive Docker-desktop personal agent with a Web UI whose observe-only extension hooks (`helpers/extension.py`) and container-user backup snapshots are strictly weaker for headless CI than Hermes's shadow-git checkpoints and OpenClaw/OpenHarness's blocking pre-tool hooks.

---

### Eliza (`elizaOS/eliza`)
- **URL:** https://github.com/elizaOS/eliza
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** TypeScript (verified via GitHub API; `package.json` requires `node >=26`)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Social/device "agentic operating system" (`vibestack` on Node `>=26` using Quint/VibeLang/Effect) built around autonomous social/crypto character plugins and cloud billing with zero tool sandboxing or pre-execution blocking hooks.

---

### QM (`yc-software/qm`)
- **URL:** https://github.com/yc-software/qm
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** TypeScript (verified via GitHub API; `package.json` requires `node >=24.22.1` and includes `@napi-rs/canvas`)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot ADOPT (Node `>=24.22.1`, Postgres, `@napi-rs/canvas` native binding, Slack/web multiplayer suite), **but** it is a high-signal TypeScript reference implementing four mechanisms directly closing our hardest security and sandboxing gaps (#5 & #8):
  1. **Tree-Sitter AST Shell Command Policy Engine:** Uses `web-tree-sitter` AST parsing with composable org-floor + scope allowlist/denylist rules (`composePolicy`, `compileSafeRegex`), defeating string/regex shell-evasion tricks (closes Gap #8).
  2. **Chunked Classifier Prompt-Injection Screener:** Screens untrusted `user_input` and `tool_response` payloads via bounded overlapping chunks (`1,600` chars / `256` char overlap) with retry backoff and configurable posture (`strict`/`auto`) to quarantine or hold suspicious outputs (closes Gap #8).
  3. **Capability-Token Egress Authz Proxy:** Standalone Node HTTP egress gate verifying signed capability tokens (`verifyCapabilityToken`), default-deny host rules, and private-IP/DNS-rebinding blocks with structured audit sinks (strengthens Three-Plane egress containment).
  4. **Ephemeral Remote `Sandbox` Interface & Immutable Git Review Gate:** Decouples agent orchestration from execution behind a single `Sandbox` router (`sandbox-routing.ts`) and installs a read-only (`chmod 555`) git-hook gate (`review-gate.ts`)—directly applicable to isolating Plane 3 test execution off the GHA host runner (closes Gap #5).
- **Where to look:** `src/policy/command-policy.ts`, `src/security/security-screener.ts`, `src/security/security-posture.ts`, `src/security/INDEX.md`, `src/egress-authz-main.ts`, `src/sandbox/sandbox.ts`, `src/sandbox/sandbox-routing.ts`, `src/sandbox/review-gate.ts`, `src/sandbox/INDEX.md`
- **Target module/layer in our repo:** `packages/core/src/security/` (AST command policy + injection screener), `packages/gateway/src/server-complete.ts`, `actions/red-proof-gate/red-proof.mjs`, and `.github/workflows/reusable-agent-tdd.yml`

---

### OpenHarness (HKUDS) (`HKUDS/OpenHarness`)
- **URL:** https://github.com/HKUDS/OpenHarness
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Python personal-agent harness (`ohmo` across Feishu/Slack/Telegram/Discord — not ADOPT), with three cleanly modularized mechanisms mapping directly to our Gaps #1, #3, #7, and #8:
  1. **Unconditional Sensitive-Path Deny List & Multi-Mode Pre/Post Hook Executor:** Hardcodes `SENSITIVE_PATH_PATTERNS` (`~/.ssh/*`, `~/.aws/*`, `~/.config/gcloud/*`, `~/.docker/config.json`, `~/.kube/config`) matched against resolved absolute paths regardless of permission mode, paired with `PreToolUse`/`PostToolUse` command, HTTP, and prompt hooks that can veto execution (closes Gaps #1 & #8).
  2. **Freshness-Scored Team Memory Retrieval & Secret-Guarded Shared Vault:** Generates compact memory manifests with age/freshness labels (`build_memory_manifest`, `memory_age_label`) to select relevant memories for prompt injection, and scans shared `team/` memory writes against secret regex rules (`SECRET_RULES`) before persisting—directly solving our write-only `.ecc/memory/team/mem_*.md` gap safely (closes Gap #3).
  3. **Real-API Multi-Turn Unfamiliar-Repo Eval Protocol:** Validates hooks + skills + multi-turn tool loops end-to-end against an external codebase by asserting actual tool-call traces and resulting file mutations rather than mocked text (informs Gap #7).
- **Where to look:** `src/openharness/permissions/checker.py`, `src/openharness/hooks/executor.py`, `src/openharness/memory/relevance.py`, `src/openharness/memory/team.py`, `src/openharness/memory/scan.py`, `src/openharness/sandbox/docker_backend.py`, `.claude/skills/harness-eval/SKILL.md`
- **Target module/layer in our repo:** `packages/core/src/security/path-guard.ts`, `packages/cli/src/commands/memory-compact.ts`, `packages/cli/src/commands/plan.ts`, `packages/cli/src/commands/tdd-red.ts`, `packages/cli/src/commands/tdd-green.ts`, `packages/cli/src/commands/build-fix.ts`, and `packages/cli/src/assets/ecc-asset-loader.ts`

---

### Ouroboros (razzant) (`razzant/ouroboros`)
- **URL:** https://github.com/razzant/ouroboros
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Experimental Python self-modifying personal agent (not ADOPT), **but** its monetary-authority and observability subsystems contain three rigorous reliability patterns directly applicable to Gaps #3, #6, and #7:
  1. **Mid-Run Budget Pause with Dispatch Fence & Same-ID Resume:** When a task hits a budget rail (`402`/ceiling), instead of failing fatally or wasting a wrap-up call, it closes a per-task dispatch fence refusing all new physical LLM sends, waits for in-flight producers to quiesce, checkpoints state, and enables deterministic same-ID resume once budget is raised (closes Gap #3).
  2. **Storage-Decoupled Durable Monetary Authority:** Isolates durable spend storage (`usage.sqlite`, `synchronous=FULL`) from pricing/budget policy so restarts, lock repairs, or pricing table updates cannot reset or rewrite historical PR spend (closes Gap #6).
  3. **Pre-Transport `model-visible ⟺ logged` Payload Seal:** Persists a cryptographic seal of each exact candidate payload at the pre-transport seam before dispatch and supports offline reconciliation sweeps to prove audit completeness (closes Gap #7).
- **Where to look:** `ouroboros/budget_pause.py`, `docs/USAGE_STORE.md`, `ouroboros/model_send_seal.py`, `docs/MODEL_SEND_OBSERVABILITY.md`
- **Target module/layer in our repo:** `packages/gateway/src/budget/rate-and-budget.ts`, `packages/gateway/src/ledger/jsonl-ledger.ts`, `packages/gateway/src/server-complete.ts`, and `packages/cli/src/context/context-gate.ts`

---

### AIlice (`myshell-ai/AIlice`)
- **URL:** https://github.com/myshell-ai/AIlice
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `MIT` (verified via GitHub API)
- **Primary Language:** Python (verified via GitHub API)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Standalone Python autonomous personal agent that executes regex-matched LLM text output immediately without structured tool-use schemas, pre-execution veto hooks, or default sandboxing, clashing with our fail-closed Three-Plane CI architecture.

---

### Talon (`thefalconry/talon`)
- **URL:** https://github.com/thefalconry/talon
- **Category:** `personal-agent-runtimes`
- **SPDX License:** `Apache-2.0` (verified via GitHub API)
- **Primary Language:** TypeScript (verified via GitHub API; `package.json` requires `node >=24.15` plus Bun and Rust/Zig/WASM/NAPI builds under `native/`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Cannot ADOPT (Node `>=24.15`, multi-language native build pipeline in `native/`, Telegram/Discord/WhatsApp chat-bot suite), **but** two implemented runtime hardening patterns map directly to Gaps #5 and #8 (note: its `docs/cache-economics.md` and `docs/per-session-metrics.md` are explicitly marked as unimplemented design plans and are excluded):
  1. **Out-of-Process Child Process-Group Supervision:** Spawns untrusted child scripts as process-group leaders and enforces out-of-process `TERM → grace → KILL` across the entire process group so backgrounded grandchildren (`sleep 9999 &`) cannot survive timeouts or parent crashes—directly improving our host/container test-runner cleanup (closes Gap #5).
  2. **Three-Stage Conservative Inbound Secret Redaction:** Applies exact stored-secret matching, typed token/PEM shape matching, and context-aware password/PIN assignment matching (avoiding prose false positives) replacing hits with `[REDACTED:<kind>]` before persistence or model input (closes Gap #8).
- **Where to look:** `native/talon-warden/README.md`, `src/core/secrets/redact.ts`, `docs/secret-drop.md`
- **Target module/layer in our repo:** `actions/red-proof-gate/red-proof.mjs` (process-group timeout/reaper cleanup for LLM-generated tests) and `packages/core/src/security/secret-redactor.ts`

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
|---|---|---|---|---|
| OpenClaw | `openclaw/openclaw` | `personal-agent-runtimes` | `ABSORB` | Absorb TS untrusted-content boundary wrapping (`external-content.ts`), pre-tool `block`/turn-taint hooks, and ordered multi-provider failover. |
| Hermes | `NousResearch/hermes-agent` | `personal-agent-runtimes` | `ABSORB` | Absorb out-of-band shadow-git checkpoint/rollback (`agent/checkpoints/manager.py`) and head/tail-protected iterative context compaction. |
| AnythingLLM | `Mintplex-Labs/anything-llm` | `personal-agent-runtimes` | `REJECT` | Interactive multi-user desktop/web RAG product suite with bundled vector DB and no transferable CI-native harness pattern. |
| nanobot | `HKUDS/nanobot` | `personal-agent-runtimes` | `REJECT` | Python chat daemon whose `bwrap` compose requires `SYS_ADMIN`/unconfined seccomp, with harness primitives superseded by `HKUDS/OpenHarness`. |
| CowAgent | `zhayujie/CowAgent` | `personal-agent-runtimes` | `ABSORB` | Absorb fail-closed POSIX shell-substitution lexer (`shell_syntax.py`) and real-code `AgentDojo`/privilege-escalation eval harnesses. |
| Khoj | `khoj-ai/khoj` | `personal-agent-runtimes` | `REJECT` | `AGPL-3.0` Python second-brain RAG suite (Obsidian/Emacs/WhatsApp) with zero tool lifecycle hooks and thin external sandbox delegation. |
| OpenJarvis | `open-jarvis/OpenJarvis` | `personal-agent-runtimes` | `ABSORB` | Absorb immutable `TaintSet` info-flow control + injection scanner (`security/taint.py`, `injection_scanner.py`) and 4-condition skill benchmark runner. |
| Agent Zero | `agent0ai/agent-zero` | `personal-agent-runtimes` | `REJECT` | Python Docker-desktop personal agent with Web UI whose observe-only hooks and container snapshots are weaker than Hermes/OpenHarness. |
| Eliza | `elizaOS/eliza` | `personal-agent-runtimes` | `REJECT` | Node `>=26` Vibestack/Quint social-agent OS oriented around autonomous social personas with zero tool sandboxing or veto hooks. |
| QM | `yc-software/qm` | `personal-agent-runtimes` | `ABSORB` | Absorb TS `web-tree-sitter` command policy, chunked prompt-injection screener, capability-token egress proxy, and remote `Sandbox` + git review-gate. |
| OpenHarness (HKUDS) | `HKUDS/OpenHarness` | `personal-agent-runtimes` | `ABSORB` | Absorb unconditional credential-path deny list + `PreToolUse` hooks, freshness-scored secret-guarded team memory, and real-API harness eval protocol. |
| Ouroboros (razzant) | `razzant/ouroboros` | `personal-agent-runtimes` | `ABSORB` | Absorb dispatch-fenced mid-run budget pause with same-ID resume (`budget_pause.py`), storage-decoupled spend authority, and pre-transport payload seal. |
| AIlice | `myshell-ai/AIlice` | `personal-agent-runtimes` | `REJECT` | Standalone Python autonomous agent executing regex-matched LLM text immediately without structured tool schemas, veto hooks, or default sandboxing. |
| Talon | `thefalconry/talon` | `personal-agent-runtimes` | `ABSORB` | Absorb process-group `TERM → grace → KILL` child supervision (`talon-warden`) and 3-stage conservative `[REDACTED:<kind>]` inbound secret redaction. |
