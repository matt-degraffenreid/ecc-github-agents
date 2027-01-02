# Audit Results — Batch 10 (`10-plugins-mcp-cli`)

- **Batch ID:** `10-plugins-mcp-cli`
- **Category:** `plugins-mcp-cli` — Plugins, MCPs, CLI tools
- **Project Count:** `18`
- **Verdict Summary:** `ADOPT: 2 | ABSORB: 5 | REJECT: 11`

---

### MCP Servers (`modelcontextprotocol/servers`)
- **URL:** https://github.com/modelcontextprotocol/servers
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0` / `MIT` (GitHub API reports `NOASSERTION` due to active MIT→Apache-2.0 transition notice in `LICENSE`; both permissive OSI)
- **Primary Language:** TypeScript
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two concrete security/state patterns (cannot ADOPT `@modelcontextprotocol/server-filesystem` directly because `src/filesystem/package.json` enforces `"engines": { "node": ">=24" }`, incompatible with our `Node >= 22.0.0` baseline): (1) **TOCTOU Symlink-Swap Mitigation in Node.js** without `openat()` by anchoring filesystem operations to directory inodes via `chdir()` + `getcwd()` verification + file-descriptor-bound reads and write-failure rollback (`pinned-directory.ts`), paired with separate allowlisted vs. read-only directory policies (`allowed-directories.ts`, `read-only-directories.ts`); (2) **Append-only JSONL Entity/Relation/Observation Knowledge Graph** (`src/memory/index.ts`) with safe home-path expansion and structured query tools as a lightweight retrieval model over persisted team memory.
- **Where to look:** `src/filesystem/pinned-directory.ts`, `src/filesystem/path-validation.ts`, `src/filesystem/allowed-directories.ts`, `src/filesystem/read-only-directories.ts`, `src/memory/index.ts`
- **Target module/layer in our repo:** `packages/core/src/security/path-guard.ts` and `packages/cli/src/util/fs-atomic.ts` (hardening workspace file reads/writes once bounded tool loops land); `packages/cli/src/commands/memory-compact.ts` (Gap 3 structured graph persistence/retrieval over `.ecc/memory/team/`).

---

### Context7 (`upstash/context7`)
- **URL:** https://github.com/upstash/context7
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT`
- **Primary Language:** TypeScript
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** SaaS-backed documentation proxy (`packages/mcp/src/lib/api.ts` calling `CONTEXT7_API_BASE_URL` on `context7.com`) requiring outbound internet egress and external API keys, violating `egress-policy: block` and Zero-Key CI constraints while closing none of our 8 verified gaps.

---

### chrome-devtools-mcp (`ChromeDevTools/chrome-devtools-mcp`)
- **URL:** https://github.com/ChromeDevTools/chrome-devtools-mcp
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `BSD-3-Clause`
- **Primary Language:** TypeScript
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive Chrome/Puppeteer DevTools debugging MCP requiring a Chrome browser binary; out of scope for our headless GitHub Actions code-review/TDD pipeline and minimal non-root Node 22 OCI runner.

---

### aider (`Aider-AI/aider`)
- **URL:** https://github.com/Aider-AI/aider
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Two proven harness mechanisms directly closing Gaps 1 and 4: (1) **AST-Backed PageRank Repo Map** (`RepoMap.get_tags_raw()` symbol extraction + `get_ranked_tags()` personalized `nx.pagerank` weighted on active/mentioned files + binary-search token-budget fitting in `get_ranked_tags_map_uncached()`), replacing our `<=200` path-list scan in `plan` and coarse `bytes/4` whole-segment truncation; (2) **Progressive Search/Replace & Unified-Diff Patcher** (`flexible_search_and_replace()` cascading exact match → relative-indent normalization → `dmp_lines_apply` fuzzy line-level diff, paired with actionable `UnifiedDiffNoMatch`/`UnifiedDiffNotUnique` retry errors), replacing brittle whole-file JSON overwrites (`ProposedFileEditSchema`).
- **Where to look:** `aider/repomap.py` (`RepoMap.get_tags_raw`, `get_ranked_tags`, `get_ranked_tags_map_uncached`, `render_tree`), `aider/coders/search_replace.py` (`flexible_search_and_replace`, `relative_indent`, `dmp_lines_apply`), `aider/coders/editblock_coder.py`, `aider/coders/udiff_coder.py`
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` (add hunk/search-replace edit schema alongside `ProposedFileEditSchema`), `packages/cli/src/context/context-gate.ts` (budget-fitted repo map injection), and `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` (targeted incremental edits instead of full-file overwrites).

---

### Playwright MCP (`microsoft/playwright-mcp`)
- **URL:** https://github.com/microsoft/playwright-mcp
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** TypeScript
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Browser-automation MCP requiring Playwright/Chromium binaries; violates pure-JS/no-install-scripts runner constraints and lies outside our headless GitHub Actions CI code-review/TDD pipeline scope.

---

### continue (`continuedev/continue`)
- **URL:** https://github.com/continuedev/continue
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** TypeScript
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Discontinued/read-only repository (README explicitly states "no longer actively maintained" after final 2.0.0 release) and a bloated multi-editor IDE extension product suite outside our headless CI scope.

---

### github-mcp-server (`github/github-mcp-server`)
- **URL:** https://github.com/github/github-mcp-server
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT`
- **Primary Language:** Go
- **Tier:** `slightly complex`
- **Verdict:** `ADOPT`
- **Confidence:** `Medium`
- **Integration surface:** `MCP server` / `OCI container` (`ghcr.io/github/github-mcp-server`, `stdio` transport)
- **License & stack compatibility:** Verified `MIT` license. Compiled as a static `CGO_ENABLED=0` Go binary packaged in a digest-pinned `gcr.io/distroless/base-debian12` OCI image (`Dockerfile`), requiring zero npm dependencies or native Node bindings; operates cleanly across a container/stdio boundary using the workflow's existing scoped `GITHUB_TOKEN` (zero raw LLM keys).
- **What it replaces or adds in our repo:** Directly addresses Gap 2 (`reusable-agent-tdd.yml` omitting actual failed job logs in `failure.log`) and Gap 1 (bounded read-only MCP tool access for `plan` and `build-fix`) via `pkg/github/actions.go` (`handleFailedJobLogs` with `failed_only`, `return_content`, and bounded `tail_lines`), strict `--read-only` mode (skips all write tools even if requested), `--toolsets actions,repos,pull_requests` least-privilege scoping, and `--lockdown-mode` (`pkg/lockdown/lockdown.go`, restricting untrusted external-author content to mitigate indirect prompt injection).
- **Adoption risk:** (1) Upstream `Dockerfile` uses `gcr.io/distroless/base-debian12` without an explicit non-root `USER` instruction — mitigate by invoking `docker run --user 10001:10001 --read-only --cap-drop=ALL` pinned by OCI digest; (2) conditional on adopting an MCP client (`@modelcontextprotocol/client`) in `packages/cli` first, and must NEVER be attached in Plane 2 (`ECC_ALLOWED_TOOLS=NONE`) or granted write toolsets; (3) note that fixing `reusable-agent-tdd.yml`'s `failure.log` directly via GitHub Actions REST log download is a simpler immediate hotfix prior to MCP adoption.

---

### MCP Python SDK (`modelcontextprotocol/python-sdk`)
- **URL:** https://github.com/modelcontextprotocol/python-sdk
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python ecosystem SDK unusable in our TypeScript/Node 22 pure-ESM workspace and completely redundant with `modelcontextprotocol/typescript-sdk`.

---

### MCP TypeScript SDK (`modelcontextprotocol/typescript-sdk`)
- **URL:** https://github.com/modelcontextprotocol/typescript-sdk
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0` (`packages/{core,client,server}/package.json` declare `Apache-2.0`; root `LICENSE` notes MIT→Apache-2.0 transition, both permissive OSI)
- **Primary Language:** TypeScript
- **Tier:** `mostly simple`
- **Verdict:** `ADOPT`
- **Confidence:** `High`
- **Integration surface:** `library` (`@modelcontextprotocol/core`, `@modelcontextprotocol/client`, `@modelcontextprotocol/server` v2.6.0)
- **License & stack compatibility:** Verified `Apache-2.0` in all three package manifests (compatible with our Apache-2.0 + MIT `NOTICE`). Pure ESM (`"type": "module"`), `"engines": { "node": ">=20" }` (Node 22 compatible), zero install/postinstall/prepare lifecycle scripts, pure-JS runtime dependencies aligned with our existing lockfile (`zod ^4.2.0` matches our `zod@4.6.7`, `jose ^6.1.3` matches our `jose@6.3.1`, plus `@opentelemetry/api ~1.9.0`, `pkce-challenge`, `cross-spawn`, `eventsource`, `eventsource-parser` — zero native `node-gyp` bindings), and upstream enforces a 7-day npm supply-chain cooldown (`pnpm-workspace.yaml` `minimumReleaseAge: 10080`).
- **What it replaces or adds in our repo:** Closes Gap 1 (single-shot completions / zero MCP support) by providing official `stdio` and Streamable HTTP MCP client/server primitives plus `./ext/skills` and `./ext/tasks` extensions for `packages/cli` (`plan`, `tdd-red`, `tdd-green`, `build-fix` bounded multi-turn tool loops using unused `ECC_MAX_TURNS` in `packages/cli/src/config/env.ts`) and `packages/gateway`, while also carrying `@opentelemetry/api` propagation hooks supporting Gap 7.
- **Adoption risk:** Expands transitive runtime deps beyond our current 4 packages (`cross-spawn`, `eventsource`, `eventsource-parser`, `pkce-challenge`, `@opentelemetry/api`); mitigate by depending only on `@modelcontextprotocol/client` (and `@modelcontextprotocol/server` only for local stdio workspace tools, omitting Express/Hono/Fastify adapters), gating installs with `npm ci --ignore-scripts && npm audit --audit-level=high && npm audit signatures`, and enforcing `ECC_ALLOWED_TOOLS=NONE` in Plane 2 so PR review remains strictly zero-tool.

---

### MCP Inspector (`modelcontextprotocol/inspector`)
- **URL:** https://github.com/modelcontextprotocol/inspector
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0` / `MIT` (GitHub API reports `NOASSERTION` due to MIT→Apache-2.0 transition notice in `LICENSE`)
- **Primary Language:** TypeScript
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Interactive developer debugging web/TUI/CLI tool (Vite/React/Mantine + Ink) requiring Node `^22.23.4` and persisting credentials to OS keychain or unencrypted `~/.mcp-inspector/secrets.json`; unsuitable for headless, zero-key CI execution.

---

### MCP Registry (`modelcontextprotocol/registry`)
- **URL:** https://github.com/modelcontextprotocol/registry
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0` / `MIT` (GitHub API reports `NOASSERTION` due to MIT→Apache-2.0 transition notice in `LICENSE`)
- **Primary Language:** Go
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Community MCP server "app store" discovery service; conflicts with our egress-blocked (`egress-policy: block`), SHA-pinned, deterministic CI supply-chain security posture.

---

### Agent Governance Toolkit (`microsoft/agent-governance-toolkit`)
- **URL:** https://github.com/microsoft/agent-governance-toolkit
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT`
- **Primary Language:** Python (also includes TypeScript SDK `agent-governance-typescript/` and Rust `policy-engine/`)
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Clean-room absorb four self-contained MIT-licensed TypeScript governance primitives (avoiding direct ADOPT of `@microsoft/agent-governance-sdk` v5.0.0 because its `package.json` lacks `"type": "module"`, pulls `js-yaml@5.4.2` + 4 `@noble/*` crypto libraries, and bundles unrelated healthcare/VS Code/WebMCP modules): (1) **Deterministic Pre/Post-Tool Policy Conflict Resolver** (`allow|deny|warn|require_approval|log` with `Global < Tenant < Organization < Agent` specificity in `src/policy.ts`); (2) **Runtime Prompt-Injection & Context-Poisoning Scanner** (`DEFAULT_PATTERNS` detecting instruction-override, role-assumption, system-prompt extraction, and context stuffing in `src/context-poisoning.ts`, plus `PromptDefense` grading in `src/prompt-defense.ts`); (3) **MCP Tool-Definition Security Scanner** flagging `tool_poisoning`, `typosquatting`, `hidden_instruction`, and `rug_pull` before registering any MCP server (`src/mcp.ts`); (4) **SHA-256 Hash-Chained Audit Logger** with `timingSafeEqual` chain verification (`src/audit.ts`).
- **Where to look:** `agent-governance-typescript/src/policy.ts`, `agent-governance-typescript/src/context-poisoning.ts`, `agent-governance-typescript/src/prompt-defense.ts`, `agent-governance-typescript/src/mcp.ts`, `agent-governance-typescript/src/audit.ts`
- **Target module/layer in our repo:** `packages/core/src/security/` (new runtime prompt-injection & MCP tool-definition scanners closing Gap 8), `packages/cli/src/commands/` (pre/post-tool policy hook before tool execution), and `packages/gateway/src/ledger/jsonl-ledger.ts` (tamper-evident hash-chain integrity on JSONL ledger rows).

---

### mcp-context-forge (`IBM/mcp-context-forge`)
- **URL:** https://github.com/IBM/mcp-context-forge
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Heavy Python/FastAPI/SQLAlchemy/Redis/Kubernetes enterprise gateway & admin web UI suite redundant with our minimal Node 22 OIDC gateway (`packages/gateway`), offering no unique CI-harness pattern beyond standard OTel/middleware better sourced elsewhere.

---

### cocoindex-code (`cocoindex-io/cocoindex-code`)
- **URL:** https://github.com/cocoindex-io/cocoindex-code
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** Python (Rust-backed `cocoindex` core)
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Cannot ADOPT directly (requires Python `>=3.11`, Rust `cocoindex`, native `sqlite-vec`, `numpy`, and `sentence-transformers`), but worth absorbing its **Content-Addressed Incremental Code Chunking & Line-Bounded Search Contract**: recursive/language-aware code chunking (`CHUNK_SIZE=1000`, `MIN_CHUNK_SIZE=250`, `CHUNK_OVERLAP=150`) memoized by `(file, language_overrides, chunker_module_sha256)`, paired with compact line-anchored `CodeChunkResult` (`file_path`, `language`, `content`, `start_line`, `end_line`, `score`) and fail-loud `_checked()` ranking validation so coding agents retrieve bounded snippets on demand instead of ingesting whole files.
- **Where to look:** `src/cocoindex_code/indexer.py` (`process_file`, chunk size/overlap config), `src/cocoindex_code/chunking.py` (`LoadedChunker.__coco_memo_key__`), `src/cocoindex_code/server.py` (`CodeChunkResult`, `SearchResultModel`), `src/cocoindex_code/query.py` (`_checked`)
- **Target module/layer in our repo:** `packages/core/src/routing/bm25-router.ts` (chunk-level indexing and line-bounded progressive disclosure replacing eager `<=64 KB` full-file skill/code injection, closing Gap 4) and `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` (on-demand snippet queries).

---

### agent-vault (`Infisical/agent-vault`)
- **URL:** https://github.com/Infisical/agent-vault
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT` (GitHub API reports `NOASSERTION` due to `ee/` clause in `LICENSE`, but no `ee/` directory exists in the repository; all code is MIT Expat)
- **Primary Language:** Go
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Upstream README explicitly deprecates this standalone repository in favor of the hosted Infisical platform (ruling out ADOPT), but two MIT-licensed Go security mechanisms are directly worth absorbing for Gaps 5 and 8: (1) **Surface-Scoped Placeholder Credential Brokering** (`ResolvedSubstitution` rewriting opaque placeholder tokens strictly inside declared `In: {"path","query","header","body"}` surfaces with CRLF header guards and `unmatched_host_policy=deny` so agent/test subprocesses never possess real tokens); (2) **Fail-Closed Private-IP & Cloud-Metadata Egress Guard** (`netguard` blocking RFC-1918, loopback, link-local, ULA, and cloud metadata endpoints like `169.254.169.254` by default with explicit CIDR allowlists).
- **Where to look:** `internal/brokercore/substitution.go` (`ResolvedSubstitution`, `ApplySubstitutions`), `internal/netguard/netguard.go` (`AllowPrivateFromEnv`, `ParseCIDRList`), `internal/broker/broker.go`, `internal/mitm/forward.go`
- **Target module/layer in our repo:** `packages/gateway/src/server-complete.ts` and `packages/gateway/src/providers/` (fail-closed outbound SSRF/metadata IP guard protecting Cloud Run / `gcp-metadata-token.ts`), plus `actions/red-proof-gate/red-proof.mjs` and `.github/workflows/reusable-agent-tdd.yml` (strict env scrubbing / brokered credential isolation during Plane 3 LLM-generated test execution).

---

### puppeteer-real-browser-mcp (`withLinda/puppeteer-real-browser-mcp-server`)
- **URL:** https://github.com/withLinda/puppeteer-real-browser-mcp-server
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT`
- **Primary Language:** TypeScript
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Anti-detection Chrome/Puppeteer scraping MCP (`rebrowser-puppeteer-core`, Turnstile widget clicker) requiring a local Chrome binary; irrelevant to headless GitHub CI code review/TDD and misaligned with enterprise security posture.

---

### Better-OpenCodeMCP (`ajhcs/Better-OpenCodeMCP`)
- **URL:** https://github.com/ajhcs/Better-OpenCodeMCP
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `NOASSERTION` (`MIT License (Non-Commercial)` in `LICENSE` — non-OSI, ADOPT-incompatible)
- **Primary Language:** TypeScript
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Non-OSI `MIT License (Non-Commercial)` prohibits commercial adoption; wraps interactive OpenCode CLI requiring raw local LLM keys and is redundant with our OIDC multi-provider `packages/gateway`.

---

### agentlog (`RyanAlberts/agentlog`)
- **URL:** https://github.com/RyanAlberts/agentlog
- **Category:** `plugins-mcp-cli`
- **SPDX License:** `MIT`
- **Primary Language:** Python
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Single-file Python CLI (`agentlog.py`) requiring raw `ANTHROPIC_API_KEY`/`GEMINI_API_KEY` that dumps the entire `decisions.jsonl` file verbatim into one LLM prompt with zero indexing, ranking, trust lifecycle, or token budgeting (would breach `ContextGate`).

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| MCP Servers | `modelcontextprotocol/servers` | `plugins-mcp-cli` | `ABSORB` | Node `>=24` blocks ADOPT; absorb Node.js TOCTOU directory-inode pinning (`pinned-directory.ts`) and JSONL graph memory schema. |
| Context7 | `upstash/context7` | `plugins-mcp-cli` | `REJECT` | SaaS docs proxy (`context7.com`) requires internet egress and external API keys, violating `egress-policy: block` and Zero-Key CI. |
| chrome-devtools-mcp | `ChromeDevTools/chrome-devtools-mcp` | `plugins-mcp-cli` | `REJECT` | Chrome/Puppeteer browser-debugging MCP requires Chrome binary and is outside headless CI review/TDD scope. |
| aider | `Aider-AI/aider` | `plugins-mcp-cli` | `ABSORB` | Absorb AST PageRank `RepoMap` (`aider/repomap.py`) and progressive search-replace/diff patcher (`search_replace.py`) for Gaps 1 & 4. |
| Playwright MCP | `microsoft/playwright-mcp` | `plugins-mcp-cli` | `REJECT` | Browser-automation MCP requires Playwright/Chromium binaries; violates pure-JS CI runner constraints and backend CI scope. |
| continue | `continuedev/continue` | `plugins-mcp-cli` | `REJECT` | Discontinued/read-only per README and a bloated multi-editor IDE extension suite outside headless CI scope. |
| github-mcp-server | `github/github-mcp-server` | `plugins-mcp-cli` | `ADOPT` | MIT distroless Go OCI MCP server adds `--read-only`, `--lockdown-mode`, `--toolsets`, and `handleFailedJobLogs` for Gaps 1 & 2. |
| MCP Python SDK | `modelcontextprotocol/python-sdk` | `plugins-mcp-cli` | `REJECT` | Python SDK unusable in our TypeScript/Node 22 ESM workspace and superseded by `modelcontextprotocol/typescript-sdk`. |
| MCP TypeScript SDK | `modelcontextprotocol/typescript-sdk` | `plugins-mcp-cli` | `ADOPT` | Official Apache-2.0 pure-ESM Node 22 SDK (zero install scripts, Zod v4 + `jose` v6 aligned) closing Gap 1 MCP/tool-loop gap. |
| MCP Inspector | `modelcontextprotocol/inspector` | `plugins-mcp-cli` | `REJECT` | Local interactive web/TUI/CLI debugger requiring Node `^22.23.4` and plaintext/keychain secret storage; unsuitable for headless CI. |
| MCP Registry | `modelcontextprotocol/registry` | `plugins-mcp-cli` | `REJECT` | Dynamic community MCP "app store" conflicts with egress-blocked, SHA-pinned deterministic CI supply-chain posture. |
| Agent Governance Toolkit | `microsoft/agent-governance-toolkit` | `plugins-mcp-cli` | `ABSORB` | Absorb MIT TS pre/post-tool `PolicyConflictResolver`, prompt-injection/MCP-poisoning scanners, and hash-chained `AuditLogger` for Gap 8. |
| mcp-context-forge | `IBM/mcp-context-forge` | `plugins-mcp-cli` | `REJECT` | Bloated Python/FastAPI/Redis/K8s enterprise gateway & UI suite redundant with our minimal Node 22 OIDC `packages/gateway`. |
| cocoindex-code | `cocoindex-io/cocoindex-code` | `plugins-mcp-cli` | `ABSORB` | Python/Rust/sqlite-vec blocks ADOPT; absorb SHA-256 memoized recursive code chunking and line-bounded `CodeChunkResult` for Gap 4. |
| agent-vault | `Infisical/agent-vault` | `plugins-mcp-cli` | `ABSORB` | Upstream deprecated standalone repo; absorb MIT surface-scoped placeholder credential brokering and `netguard` metadata-IP blocking. |
| puppeteer-real-browser-mcp | `withLinda/puppeteer-real-browser-mcp-server` | `plugins-mcp-cli` | `REJECT` | Anti-detection Chrome scraping MCP requiring Chrome binary; irrelevant to headless CI pipeline and enterprise security posture. |
| Better-OpenCodeMCP | `ajhcs/Better-OpenCodeMCP` | `plugins-mcp-cli` | `REJECT` | Non-OSI `MIT License (Non-Commercial)`; wraps OpenCode CLI with raw keys and duplicates `packages/gateway` multi-provider routing. |
| agentlog | `RyanAlberts/agentlog` | `plugins-mcp-cli` | `REJECT` | Single-file Python CLI requiring raw keys that dumps entire `decisions.jsonl` verbatim into one prompt with zero ranking or budgeting. |
