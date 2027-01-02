# Audit Results — Batch 03 (`03-coding-agent-products-p2`)

- **Batch ID:** `03-coding-agent-products-p2`
- **Category:** `coding-agent-products` — Coding agent products, Part 2/2
- **Project Count:** `16`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 10 | REJECT: 6`
- **Baseline Profile:** `.audit/repo-profile.md`
- **Verification Date:** `2026-12-31` (live GitHub API verification of SPDX licenses, primary languages, archive/availability status, manifests, docs, and source files)

---

### Kilo Code (`Kilo-Org/kilocode`)
- **URL:** https://github.com/Kilo-Org/kilocode
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified `LICENSE`: `Copyright (c) 2026 Kilo Code | Copyright (c) 2025 opencode`)
- **Primary Language:** `TypeScript` (Bun/Turbo monorepo)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two-stage cache-aware context compaction and stale tool-output pruning (`PRUNE_MINIMUM = 20_000`, `PRUNE_PROTECT = 40_000`, `PRUNE_PROTECTED_TOOLS = ["skill"]`, `TOOL_OUTPUT_MAX_CHARS = 2_000`, bounded recent-turn preservation `MIN/MAX_PRESERVE_RECENT_TOKENS`, and explicit `PruneReason = "normal" | "post-compaction" | "payload-limit"` so pruning occurs at cache-invalidating boundaries without thrashing prompt-prefix caches), paired with a pre-tool plugin interception hook (`tool.execute.before`) capable of blocking sensitive reads/writes before execution. (Not ADOPT-viable because it is a Bun/Effect-TS/SQLite IDE+CLI monorepo.)
- **Where to look:** `packages/opencode/src/session/compaction.ts`, `packages/opencode/src/plugin/index.ts`, `packages/opencode/src/permission/`
- **Target module/layer in our repo:** `packages/cli/src/context/context-gate.ts` (Gap 4: replace coarse `bytes/4` whole-segment dropping with protected-window tool-output pruning and cache-boundary compaction) and future multi-turn tool-loop middleware in `packages/cli/src/commands/` (Gap 1 & Gap 8).

---

### Roo Code (`RooCodeInc/Roo-Code`)
- **URL:** https://github.com/RooCodeInc/Roo-Code
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Archived GitHub repository (`archived: true`, shut down upstream in favor of hosted Roomote) for a host-privileged VS Code extension (`webview-ui/`) with zero lifecycle hooks whose context-condensing ideas are better maintained in active successors like `Kilo-Org/kilocode`.

---

### jcode (`1jehuang/jcode`)
- **URL:** https://github.com/1jehuang/jcode
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT`
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two transferable harness patterns: (1) **Fail-closed session-creation tool-policy ceilings** (`read_only: true` intersected with exact canonical `tool_allowlist`, `[]` disabling all tools, enforced before turn 1, invariant across resume/fork/reconnect, and gated on explicit `session_tool_policy` capability negotiation so older runtimes cannot silently ignore restrictions); and (2) **Usage-exhaustion vs. transient-429 failover routing**, distinguishing definitive plan/quota exhaustion from temporary HTTP `429` rate limits before triggering same-provider or cross-provider pool failover.
- **Where to look:** `docs/HARNESS_TOOL_POLICY.md`, `docs/USAGE_LIMIT_ROUTING.md`
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` and `packages/gateway/src/server-complete.ts` (Gap 1 & Gap 8: enforce an immutable session-level tool ceiling at the gateway boundary) plus `packages/gateway/src/providers/index.ts` and `packages/gateway/src/budget/rate-and-budget.ts` (Gap 6: multi-provider failover distinguishing transient `429` throttles from hard quota exhaustion).

---

### Prime Agent (`PrimeIntellect-ai/prime-agent`)
- **URL:** https://github.com/PrimeIntellect-ai/prime-agent
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT` (verified full `LICENSE` text: `The MIT License (MIT)` with Mario Zechner Pi TS port notice; GitHub API reports `NOASSERTION` due to trailing attribution block)
- **Primary Language:** `Rust` (plus Python `prime-agent-runtime/`; catalog tag `typescript` is stale)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Hardened untrusted-repo `git` capture and workspace-snapshot gate suppression:** When evaluating post-turn quality gates inside an untrusted checkout, compute a SHA-256 workspace snapshot to skip re-running a failing gate on an unchanged tree, and invoke every `git` probe with fixed CLI config overrides that close hostile repo execution vectors (`fsmonitor` hooks, index-write hooks, promisor lazy fetches, external diff/textconv programs, and submodule reads), explicitly accounting for the residual `.gitattributes` clean/process filter threat. *(Explicitly do NOT absorb Prime Agent's self-modifying "Continual Harness" prompt/skill self-editing, which violates our immutable Three-Plane Isolation and anti-green-fake invariants.)*
- **Where to look:** `crates/pa-core/src/autonomous/gates.rs`, `crates/pa-core/src/autonomous/driver.rs`
- **Target module/layer in our repo:** `actions/red-proof-gate/red-proof.mjs`, `packages/cli/src/commands/static-gates.ts`, and `packages/core/src/security/path-guard.ts` (Gap 5 & Gap 8: harden `git` subprocess invocations against malicious PR `.git/config` hook/textconv execution and avoid redundant gate runs on unchanged worktrees).

---

### Orchestrator (`OrchestratorInc/agent-orchestrator`)
- **URL:** https://github.com/OrchestratorInc/agent-orchestrator
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `TypeScript` (UI/packages) + `Go` (`backend/`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Head-SHA-scoped GitHub check observation and bounded CI-failure steering:** Separately inspects GitHub check suites and commit statuses on the exact PR `head` SHA (distinguishing permanently queued/non-running third-party App suites from active or failed check runs) and records failing check references `(name, commitHash, url)` in a TTL/size-bounded steering tracker (`ciSteerTrackMax`, `ciSteerTrackTTL`) so automated recovery steers only on verified current-SHA CI failures rather than stale checks or bare job/step names.
- **Where to look:** `backend/internal/adapters/scm/github/head_checks.go`, `backend/internal/lifecycle/ci_steer_verify.go`, `docs/scm-observer.md`
- **Target module/layer in our repo:** `.github/workflows/reusable-agent-tdd.yml` (lines 1043–1084 `self-heal-ci` check/log collection) and `packages/cli/src/commands/build-fix.ts` (Gap 2: replace job/step-name-only `failure.log` with head-SHA-scoped failing check-run/log retrieval and deduplicated CI steering).

---

### eigent (`eigent-ai/eigent`)
- **URL:** https://github.com/eigent-ai/eigent
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `TypeScript` (Electron desktop frontend + Python `backend/` CAMEL-AI Workforce)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Bloated Electron desktop Cowork GUI suite (`electron/`, `electron-builder.json`) wrapping a Python CAMEL-AI multi-agent backend, outside `ecc-github-agents`'s headless GitHub Actions CI scope with no distinct transferable CI harness mechanism.

---

### cc-haha (`NanmiCoder/cc-haha`)
- **URL:** https://github.com/NanmiCoder/cc-haha
- **Category:** `coding-agent-products`
- **SPDX License:** `NOASSERTION` (`cc-haha Community Source License 1.1` — non-OSI source-available with "No Claude" restriction)
- **Primary Language:** `TypeScript`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Non-OSI Community Source License 1.1 (ADOPT-incompatible) and bloated Electron/mobile/chat-app desktop workbench (`desktop/`, `mobile/`, desktop pets, WeChat/Feishu/Telegram bridges) wrapping local agent CLIs with no transferable headless CI pattern.

---

### Empryo (`proxysoul/Empryo`)
- **URL:** https://github.com/proxysoul/Empryo
- **Category:** `coding-agent-products`
- **SPDX License:** `NOASSERTION` (`LicenseRef-Empryo-1.0` in `LICENSE`; `BUSL-1.1` in `SOULFORGE_LICENSE.md` and `package.json` — strictly ADOPT-incompatible; clean-room ABSORB only)
- **Primary Language:** `TypeScript` (Bun runtime with `bun:sqlite`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** *(Clean-room design absorption only — do not copy code due to non-OSI `LicenseRef-Empryo-1.0` / `BUSL-1.1` licensing.)* **Token-budgeted structural repository map paired with AST symbol-level surgical editing:** Builds a repository map bounded by `DEFAULT_TOKEN_BUDGET` combining extracted symbol signatures, doc comments, cross-file import graphs, recent `git log` co-change couplings, and MinHash/Jaccard clone detection, then executes edits via named AST/structural operations with an undoable edit stack rather than regenerating entire files.
- **Where to look:** `src/core/intelligence/repo-map.ts`, `src/core/intelligence/clone-detection.ts`, `src/core/tools/ast-edit.ts`, `src/core/tools/structural-edit.ts`, `src/core/compaction/working-state.ts`
- **Target module/layer in our repo:** `packages/cli/src/commands/plan.ts` and `packages/core/src/routing/bm25-router.ts` (Gap 4: replace 200-path manifest-only scanning with a token-budgeted symbol/import/co-change repo map) plus `packages/core/src/schemas/index.ts` and `packages/cli/src/commands/{tdd-red,tdd-green,build-fix}.ts` (Gap 1: replace full-file `ProposedFileEditSchema` overwrites with targeted symbol/hunk edits).

---

### Tianshu Harness (`Primordial-Order/Tianshu-harness`)
- **URL:** https://github.com/Primordial-Order/Tianshu-harness
- **Category:** `coding-agent-products`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three directly transferable TypeScript harness mechanisms: (1) **5-phase `RuntimeHookPipeline` (`preTurn → afterPerception → postTool → postTurn → postSession`) & typed `HookRegistry`** (`PreToolUse`, `PostToolUse`, `PreCompact`, `SubagentStop`) giving a clean execution architecture for our currently unused bundled `ecc-universal` `hooks/`; (2) **Trajectory-level Evidence Gate & externalized Goal Contracts** distinguishing `PROBE_TOOLS` (reads, grep, dry-run/test verification) from `DECISION_TOOLS` (`edit_file`, `write_file`, `deliver_task`) to block hollow "should be fixed" completions unless concrete verification evidence was observed after the last mutation; and (3) **Multi-tier context compaction** (`stale-round`, `semantic-prune`, `code-fold`, `boundary-archive`, `reclaim-estimate`). *(Not ADOPT-viable: `package.json` requires `node: ^24.22.1 || ^26.12.1`, runs a `postinstall` script, and depends on native/heavy packages `@ast-grep/napi`, `playwright-core`, optional `better-sqlite3`, and `native/job-launch.c`.)*
- **Where to look:** `docs/architecture-overview.md`, `src/hooks/registry.ts`, `src/agent/evidence-gate.ts`, `src/agent/goal-tracker.ts`, `src/agent/goal-criteria.ts`, `src/compact/stale-round.ts`, `src/compact/semantic-prune.ts`, `src/compact/boundary-archive.ts`
- **Target module/layer in our repo:** `packages/cli/src/assets/ecc-asset-loader.ts` and `packages/cli/src/commands/{tdd-red,tdd-green,build-fix}.ts` (Gap 1, Gap 2 & Gap 8: wire bundled `ecc-universal` hooks into a typed pre/post-tool pipeline with evidence-gated completion) plus `packages/cli/src/context/context-gate.ts` (Gap 4: stale-round and semantic compaction).

---

### AgentBox (`madarco/agentbox`)
- **URL:** https://github.com/madarco/agentbox
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Developer-workstation tray/hub fleet manager (`apps/hub`, `native/vz-helper`, macOS `.dmg`, local `docker commit` `agentbox-ckpt-*` image checkpoints) built to forward personal LLM subscriptions/skills into persistent boxes; conflicts with our stateless zero-key GitHub Actions OIDC runner model and adds no novel hardening beyond standard Docker `--memory`/`--cpus`/`--pids-limit` flags.

---

### claw-code-agent (`HarnessLab/claw-code-agent`)
- **URL:** https://github.com/HarnessLab/claw-code-agent
- **Category:** `coding-agent-products`
- **SPDX License:** `NO LICENSE` (GitHub API `license: null`, no `LICENSE` file in repo, no `license` field in `pyproject.toml`)
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Unlicensed (ADOPT-incompatible) Python reimplementation of Claude Code with a localhost FastAPI GUI and host-level CLI permission flags (`--allow-write`/`--allow-shell`); its static tool-name deny list (`src/hook_policy.py`) is weaker than our existing Three-Plane Isolation and static guards.

---

### Proliferate (`proliferate-ai/proliferate`)
- **URL:** https://github.com/proliferate-ai/proliferate
- **Category:** `coding-agent-products`
- **SPDX License:** `Unknown / Unavailable` (HTTP 404 on GitHub; catalog deep dive previously recorded `AGPL-3.0`)
- **Primary Language:** `TypeScript` (per catalog; repository currently unreachable)
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Repository `proliferate-ai/proliferate` returns HTTP 404 (`orgs/proliferate-ai/repos` has zero public repositories) and was previously cataloged as an AGPL-3.0 self-hosted AI IDE control plane (Caddy + Postgres + API), making it both ADOPT-incompatible and uninspectable.

---

### rpi (`bigfish1913/pi-rust`)
- **URL:** https://github.com/bigfish1913/pi-rust
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT`
- **Primary Language:** `Rust`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Host-owned crash-resumable durable JSONL journal boundary** decoupling domain contracts (`control`, `execution`, `ledger`, `progress`) from the storage commit boundary (`storage/jsonl.rs`), where the host owns append acknowledgement, branch identity, and deterministic resume from the last committed frame after crashes/budget-stops — paired with strict schema-constrained decoding and per-request budget guards (`strict_schema.rs`, `request_budget.rs`, `overflow.rs`).
- **Where to look:** `crates/rpi-durable/src/lib.rs`, `crates/rpi-durable/src/domain/ledger.rs`, `crates/rpi-durable/src/storage/jsonl.rs`, `crates/rpi-ai/src/strict_schema.rs`, `crates/rpi-ai/src/request_budget.rs`
- **Target module/layer in our repo:** `packages/core/src/state/pipeline-state.ts` and `packages/gateway/src/ledger/jsonl-ledger.ts` (Gap 3 & Gap 6: committed-frame JSONL checkpointing to resume runs after `ContextGateExceededError` exit 2 / `402` and rehydrate `prSpent` across gateway restarts) plus `packages/core/src/schemas/index.ts` (Gap 1: strict structured-output schema enforcement).

---

### Orbi (`orbi-build/orbi`)
- **URL:** https://github.com/orbi-build/orbi
- **Category:** `coding-agent-products`
- **SPDX License:** `AGPL-3.0` (strictly ADOPT-incompatible; clean-room ABSORB only)
- **Primary Language:** `Python` (`>= 3.14`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** *(Clean-room design absorption only — AGPL-3.0 is ADOPT-incompatible, and its systemd/Pi runner duplicates our GHA pipeline.)* Three sharp GitHub-native hardening patterns: (1) **Fail-closed `repository_permission` comment trust** — never trust GitHub's `authorAssociation` (`MEMBER`/`COLLABORATOR`/`CONTRIBUTOR`) for steering commands because read-only members/collaborators can carry those labels; verify actual write permission via GitHub API with per-author memoization and propagate API errors fail-closed; (2) **Volatile-token-stripped `failure_fingerprint`** — strip 8–40 hex SHAs/run IDs, ISO timestamps, durations, and IP:port tuples before hashing failure text so stall detection (`computeErrorHash`) does not suffer false misses or drift; and (3) **CI-enforced Safety Matrix** binding every documented security/delivery claim to a live test ID verified in CI.
- **Where to look:** `src/orbi/comment_trust.py`, `src/orbi/failure_fingerprint.py`, `docs/safety-matrix.mdx`
- **Target module/layer in our repo:** `.github/workflows/reusable-agent-plan.yml` & `.github/workflows/reusable-agent-tdd.yml` (Gap 8: enforce `repository_permission` write-access checks on trigger comments), `packages/core/src/state/pipeline-state.ts` (Gap 2: normalize volatile tokens before `computeErrorHash` stall detection), and `docs/SECURITY.md` (Gap 7: CI-checked safety-claim-to-test-ID matrix).

---

### intentic (`intentic/intentic`)
- **URL:** https://github.com/intentic/intentic
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript` (plus Rust `_sandbox/netd` and Tauri desktop shell)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** **Dependency-free Node-builtin `.mjs` output cleaners with polyglot baseline-diffed test digests and offline checksum-verified PII/secret detection:** `_sandbox/output-cleaners` uses zero third-party deps (only `node:crypto`, `node:fs`, `node:path`, `node:child_process`) to redact secrets on every code path, fold repetitive log templates, cap verbose command/MCP output while keeping raw text retrievable, and parse polyglot test runners (`vitest`, `jest`, `pytest`, `cargo test`, `go test`, `deno test`, `npm test`) into concise failure digests compared against clean `main` baselines; `_sandbox/privacy-detect` adds zero-network, zero-model checksum-validated identifier/PII detection tuned to avoid corrupting code identifiers. *(Not ADOPT-viable directly because both packages are `"private": true` inside the full Tauri/web workspace monorepo.)*
- **Where to look:** `_sandbox/output-cleaners/README.md`, `_sandbox/output-cleaners/src/cleaners.mjs`, `_sandbox/output-cleaners/src/test-digest.mjs`, `_sandbox/output-cleaners/src/log-templates.mjs`, `_sandbox/output-cleaners/src/short-secrets.mjs`, `_sandbox/privacy-detect/README.md`, `_sandbox/privacy-detect/src/checksums.ts`
- **Target module/layer in our repo:** `.github/workflows/reusable-agent-tdd.yml` & `packages/cli/src/commands/build-fix.ts` (Gap 2: compact polyglot test-failure digests for `self-heal-ci` and `build-fix`), `packages/cli/src/context/context-gate.ts` (Gap 4: bounded tool-output trimming with retrievable raw spillover), and `packages/core/src/security/secret-redactor.ts` (Gap 8: checksum-validated secret/PII detection without code-identifier false positives).

---

### YYLO (`yylo-dev/yylo`)
- **URL:** https://github.com/yylo-dev/yylo
- **Category:** `coding-agent-products`
- **SPDX License:** `MIT`
- **Primary Language:** `Rust` (zero external Cargo crates; catalog tag `typescript` is stale)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two zero-dependency deterministic governance patterns: (1) **Merkle path-closure validation receipts** computing a deterministic SHA-256 receipt over `(command, cwd, toolchain_version, git blob/tree OIDs of declared input_paths)` via a single batched `git cat-file --batch-check` call so verification proofs cryptographically bind to exact input tree state without `actions/cache`; and (2) **Zero-token deterministic `Allow | Confirm | Deny` pre-execution safeguards** matching normalized full paths and basenames (with OS case-sensitivity normalization) against config-driven `deny_paths`, `deny_commands`, and `confirm_commands`.
- **Where to look:** `yylo-flow-rs/src/receipt.rs`, `yylo-cli/src/safeguards.rs`, `yylo-flow-rs/src/merge.rs`
- **Target module/layer in our repo:** `actions/red-proof-gate/red-proof.mjs` and `packages/core/src/state/pipeline-state.ts` (Gap 3 & Gap 5: bind red/green verification receipts cryptographically to exact Git blob/tree OIDs) plus `packages/core/src/security/path-guard.ts` & `packages/core/src/security/config-protection.ts` (Gap 8: declarative pre-tool `deny_paths`/`deny_commands` policy engine).

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
|---|---|---|---|---|
| Kilo Code | `Kilo-Org/kilocode` | `coding-agent-products` | `ABSORB` | Cache-boundary-aware compaction + 40k-token protected tool-output pruning (`compaction.ts`) and `tool.execute.before` hook for `context-gate.ts` and tool-loop gating. |
| Roo Code | `RooCodeInc/Roo-Code` | `coding-agent-products` | `REJECT` | Archived VS Code extension (`archived: true`) with host-privileged approval UI and zero lifecycle hooks; superseded by active forks like `Kilo-Org/kilocode`. |
| jcode | `1jehuang/jcode` | `coding-agent-products` | `ABSORB` | Immutable session-creation `tool_allowlist` ceiling (`HARNESS_TOOL_POLICY.md`) and transient-429 vs. quota-exhaustion failover routing (`USAGE_LIMIT_ROUTING.md`) for gateway/failover gaps. |
| Prime Agent | `PrimeIntellect-ai/prime-agent` | `coding-agent-products` | `ABSORB` | Hardened untrusted-repo `git` CLI overrides and workspace-snapshot gate suppression (`autonomous/gates.rs`) for `red-proof.mjs`/`static-gates.ts` (excluding self-modifying prompts). |
| Orchestrator | `OrchestratorInc/agent-orchestrator` | `coding-agent-products` | `ABSORB` | Head-SHA GitHub check-suite/check-run observation and TTL-bounded CI-failure steering (`head_checks.go`, `ci_steer_verify.go`) to fix blind `self-heal-ci` logs in `reusable-agent-tdd.yml`. |
| eigent | `eigent-ai/eigent` | `coding-agent-products` | `REJECT` | Bloated Electron desktop Cowork GUI suite wrapping Python CAMEL-AI Workforce, outside headless GitHub Actions CI scope. |
| cc-haha | `NanmiCoder/cc-haha` | `coding-agent-products` | `REJECT` | Non-OSI Community Source License 1.1 and bloated Electron/mobile/chat-app desktop workbench (+ desktop pets) wrapping local agent CLIs. |
| Empryo | `proxysoul/Empryo` | `coding-agent-products` | `ABSORB` | Clean-room design study (non-OSI `LicenseRef-Empryo-1.0`/`BUSL-1.1`) of token-budgeted symbol/import/co-change `repo-map.ts` and AST symbol edits (`ast-edit.ts`) for Gaps 1 & 4. |
| Tianshu Harness | `Primordial-Order/Tianshu-harness` | `coding-agent-products` | `ABSORB` | 5-phase `RuntimeHookPipeline`/`HookRegistry`, trajectory-level `evidence-gate.ts`, externalized `goal-tracker.ts`, and `src/compact/` tiers for hooks, completion gating, and compaction. |
| AgentBox | `madarco/agentbox` | `coding-agent-products` | `REJECT` | Developer-workstation tray/hub manager passing personal subscriptions into `docker commit` boxes; conflicts with stateless zero-key GHA OIDC runners with no novel hardening. |
| claw-code-agent | `HarnessLab/claw-code-agent` | `coding-agent-products` | `REJECT` | Unlicensed Python Claude Code clone with localhost FastAPI GUI and host-level CLI permission flags weaker than existing Three-Plane guards. |
| Proliferate | `proliferate-ai/proliferate` | `coding-agent-products` | `REJECT` | Repository returns HTTP 404 (org has 0 public repos) and was previously cataloged as an AGPL-3.0 self-hosted AI IDE control plane (uninspectable and ADOPT-incompatible). |
| rpi | `bigfish1913/pi-rust` | `coding-agent-products` | `ABSORB` | Host-owned crash-resumable JSONL frame journal (`rpi-durable`) and strict schema/request-budget enforcement (`rpi-ai`) for `pipeline-state.ts`, `jsonl-ledger.ts`, and `schemas/index.ts`. |
| Orbi | `orbi-build/orbi` | `coding-agent-products` | `ABSORB` | Clean-room study (AGPL-3.0) of fail-closed `repository_permission` comment trust, volatile-token-stripped `failure_fingerprint`, and CI-enforced `safety-matrix.mdx`. |
| intentic | `intentic/intentic` | `coding-agent-products` | `ABSORB` | Dependency-free Node-builtin `.mjs` output cleaners, polyglot main-baseline `test-digest.mjs`, and offline checksum `privacy-detect` for `build-fix.ts`, `context-gate.ts`, and `secret-redactor.ts`. |
| YYLO | `yylo-dev/yylo` | `coding-agent-products` | `ABSORB` | Batched `git cat-file --batch-check` Merkle validation receipts (`receipt.rs`) and zero-token `Allow` / `Confirm` / `Deny` path/command safeguards (`safeguards.rs`) for `red-proof.mjs` and `path-guard.ts`. |
