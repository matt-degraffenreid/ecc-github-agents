# Batch Audit Results: `11-memory`

- **Batch ID:** `11-memory`
- **Category:** `memory` — Memory and state
- **Project Count:** `7`
- **Verdict Summary:** `ADOPT: 1 | ABSORB: 4 | REJECT: 2`

---

### claude-mem (`thedotmack/claude-mem`)

- **URL:** https://github.com/thedotmack/claude-mem
- **Category:** `memory`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **3-layer progressive disclosure retrieval (`search` → `timeline` → `get_observations`):** Returns a compact observation index first, fetches chronological surrounding context second, and hydrates full payloads only for chosen IDs—avoiding eager whole-document context dumps.
  2. **Bounded RRF single-term widening cap & diacritic-folded lexical scoring:** When an AND-query yields no rows and falls back to single-term OR hits, caps fallback votes at `WIDENED_SINGLE_TERM_WEIGHT = (RRF_K + 1) / (RRF_K + SEMANTIC_LEG_CANDIDATES) ** 2` so fallback keyword matches break ties without ever outranking multi-term/primary hits, paired with NFD Unicode diacritic folding (`lexicalTokens`) and numeric correction ordering (`preferNumericCorrections`).
  *(Not ADOPT: `package.json` ships native `sharp` in runtime `dependencies` plus `better-sqlite3` and 20+ native `tree-sitter-*` grammars in `allowScripts`, and depends on a persistent Bun worker daemon + SQLite/Chroma store incompatible with zero-install-script stateless CI runners.)*
- **Where to look:** `src/servers/mcp-server.ts`, `src/services/worker/search/SearchOrchestrator.ts`, `src/services/worker/search/numeric-decision-order.ts`, `docs/architecture/state-machines.md`, `docs/architecture/layer-3-replay.md`
- **Target module/layer in our repo:** `packages/core/src/routing/bm25-router.ts` (multi-stage L1 index → L2 snippet → L3 full-body progressive disclosure for skills and memories, closing Gap 4) and `packages/cli/src/context/context-gate.ts` + `packages/cli/src/commands/{plan,tdd-red,tdd-green,build-fix}.ts` (budgeted memory hydration, closing Gap 3).

---

### Mem0 (`mem0ai/mem0`)

- **URL:** https://github.com/mem0ai/mem0
- **Category:** `memory`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python` (monorepo also ships `mem0-ts`)
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python-first + heavy `mem0-ts` SDK requiring raw LLM/embedding keys (`openai`, `@anthropic-ai/sdk`) and external vector stores or native `better-sqlite3` (`mem0-ts/package.json` `onlyBuiltDependencies`, `mem0-ts/src/oss/package.json`), while its 2026 token-efficient algorithm gains are managed-platform-only (`README.md`) and OSS prompts (`mem0/configs/prompts.py`) target consumer chatbot personalization rather than headless CI repos.

---

### cognee (`topoteretes/cognee`)

- **URL:** https://github.com/topoteretes/cognee
- **Category:** `memory`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python `3.10–3.14` knowledge-graph + vector-DB memory platform (`pyproject.toml`: `litellm`, `openai`, `numpy`, `sqlalchemy`, `aiosqlite`, `huggingface-hub`, `tokenizers`) requiring persistent graph/vector backends and raw LLM keys or local models, incompatible with stateless Node 22 zero-key CI and offering no distinct CI-portable pattern over Graphiti, Hippo, or Deja.

---

### Graphiti (Zep) (`getzep/graphiti`)

- **URL:** https://github.com/getzep/graphiti
- **Category:** `memory`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **Bi-temporal fact validity & non-destructive contradiction invalidation:** Separates domain/codebase validity window (`valid_at`, `invalid_at`) from ingestion/transaction time (`created_at`, `expired_at`) on `EntityEdge`, preserving immutable provenance (`episodes`) while superseding contradicted facts via `apply_temporal_invalidation` and `resolve_edge_contradictions` instead of deleting history.
  2. **Future-tense temporal bound normalization (`normalize_future_temporal_bounds`):** Distinguishes planned/scheduled statements from active invariants so aspirational PR comments or TODOs do not overwrite currently valid codebase facts.
  *(Not ADOPT: Python runtime requiring an external graph database such as Neo4j/FalkorDB/Kuzu plus LLM and embedding API keys.)*
- **Where to look:** `graphiti_core/edges.py` (`EntityEdge`), `graphiti_core/utils/maintenance/edge_operations.py` (`apply_temporal_invalidation`, `resolve_edge_contradictions`), `graphiti_core/utils/maintenance/temporal_edge_utils.py` (`normalize_future_temporal_bounds`)
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` (`MemoryEntrySchema` — add bi-temporal `validFromCommitSha`, `invalidatedByCommitSha`, `supersededById`, and `expiredAt` fields) and `packages/cli/src/commands/memory-compact.ts` (invalidate contradicting `.ecc/memory/team/mem_*.md` entries during post-merge compaction instead of blind append-only writes, closing Gap 3).

---

### beads (`gastownhall/beads`)

- **URL:** https://github.com/gastownhall/beads
- **Category:** `memory`
- **SPDX License:** `MIT` *(catalog listed `unknown`; verified live via GitHub API `license.spdx_id: "MIT"`)*
- **Primary Language:** `Go`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **Collision-free base36 SHA-256 hash IDs & deterministic canonical slug derivation:** `GenerateHashID` / `EncodeBase36` prevents merge collisions when parallel PR branches create `.ecc/memory/team/mem_*.md` files concurrently, while `DeriveKey` deterministically maps normalized memory content (first 8 hyphen segments, 60-byte cap) to a stable key so re-remembering an updated fact updates in place rather than duplicating.
  2. **Tiered semantic compaction & compare-and-set (CAS) state transitions:** `Compactor` gates decay via `CheckEligibility` → `SnapshotIssue` → `ApplyCompaction` (with `DryRun` fallback when no LLM is available), and `PROPOSAL-cas-conditional-update.md` (`--if-status`, `--if-assignee`) eliminates check-then-act races on multi-step workflow state updates.
  *(Not ADOPT: Go binary backed by embedded/remote Dolt SQL database, CGO `mattn/go-sqlite3`, and `anthropic-sdk-go` in `go.mod`, unsuitable for pure-JS stateless GitHub Actions runners.)*
- **Where to look:** `internal/idgen/hash.go` (`GenerateHashID`, `EncodeBase36`), `internal/memoryapi/memoryapi.go` (`DeriveKey`), `internal/compact/compactor.go` (`Compactor`, `compactableStore`), `PROPOSAL-cas-conditional-update.md`
- **Target module/layer in our repo:** `packages/cli/src/commands/memory-compact.ts` (collision-free memory IDs, canonical key deduplication, and tiered compaction), `packages/core/src/schemas/index.ts` (`PipelineStateSchema` & `MemoryEntrySchema`), and `packages/cli/src/util/fs-atomic.ts` + `.github/workflows/reusable-agent-tdd.yml` (CAS-guarded durable step checkpoint/resume transitions, closing Gap 3).

---

### deja (`vshulcz/deja-vu`)

- **URL:** https://github.com/vshulcz/deja-vu
- **Category:** `memory`
- **SPDX License:** `MIT`
- **Primary Language:** `Go`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **Git-backed conflict-free team knowledge shards with deterministic replay & trust promotion:** Stores team knowledge in append-only per-author JSONL shards (`shards/<member>.jsonl`) with `OpUpsert`/`OpRetract` tombstones, bounded digests (`MaxSummaryRunes = 240`, `MaxBodyBytes = 4096`), expiring handoffs (`DefaultHandoffTTLDays = 14`), and explicit trust promotion (`StatusUnverified` → `StatusVerified` via human verify or `>=2` corroborating members).
  2. **Zero-LLM Git blob-OID staleness demotion:** Binds each team card to repo-relative `FileRef { Path, Blob }` (HEAD blob OID) and deterministically scales retrieval rank by `TeamRankVerified = 1.35`, `TeamRankUnverified = 0.85`, and `TeamRankStale = 0.45` whenever referenced file blobs change or disappear.
  3. **Role-segregated index postings & minimal single-tool MCP server:** Separates `command`/`edit`/`files`/`tool-output`/`summary` postings so compaction summaries never dilute primary evidence, and keeps MCP schema overhead to 1 tool (~477 tokens) with bounded deadline fallback (`LateView`).
  *(Not ADOPT: Go binary whose `action.yml` downloads release tarballs from GitHub Releases at runtime—incompatible with `step-security/harden-runner` `egress-policy: block`—and primarily targets local multi-IDE session transcripts.)*
- **Where to look:** `internal/team/card.go` (`FileRef`, `Event`, `StatusVerified`/`StatusUnverified`, `OpRetract`, `DefaultHandoffTTLDays`), `internal/team/replay.go` (`ReplayShards`), `internal/index/team_index.go` (`TeamRankVerified`, `TeamRankUnverified`, `TeamRankStale`), `internal/mcpserver/server.go`, `docs/ARCHITECTURE.md`
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` (`MemoryEntrySchema` — add `fileRefs: [{ path, blobOid }]`, `trust: "unreviewed" | "verified" | "retracted"`, and `ttlDays` for `handoff`), `packages/cli/src/commands/memory-compact.ts` + `.github/workflows/reusable-agent-memory.yml` (conflict-free shard/entry lifecycle and blob-OID binding), and `packages/core/src/routing/bm25-router.ts` (deterministic Git-blob staleness & trust rank multipliers, closing Gap 3 & Gap 4).

---

### Hippo (`kitfunso/hippo-memory`)

- **URL:** https://github.com/kitfunso/hippo-memory
- **Category:** `memory`
- **SPDX License:** `MIT`
- **Primary Language:** `TypeScript`
- **Tier:** `mostly simple`
- **Verdict:** `ADOPT`
- **Confidence:** `Medium`
- **Integration surface:** `library` (programmatic pure-ESM npm package `hippo-memory` via subpath exports `hippo-memory`, `hippo-memory/search`, and `hippo-memory/store-kit`; do **not** run `hippo init`'s interactive hook/cron/embedder installer).
- **License & stack compatibility:** Verified SPDX `MIT` (`package.json` `"license": "MIT"`, GitHub API `spdx_id: "MIT"`), Apache-2.0 compatible; **zero runtime npm dependencies** (no `dependencies` field in `package.json`), zero `preinstall`/`install`/`postinstall` scripts, pure ESM (`"type": "module"`), zero native `node-gyp` addons (`src/db/sqlite.ts` uses Node 22 built-in `node:sqlite` `DatabaseSync` rather than `better-sqlite3`). Optional embedding peerDeps (`@huggingface/transformers`, `@xenova/transformers`) are unused on the default BM25/strength path; works 100% offline with zero LLM API keys. Declares `engines.node: ">=22.16.0"`, satisfied by our CI/Docker runtime (`node:22-bookworm-slim`, local Node `v22.23.5`), requiring a minor bump from `ecc-github-agents`'s `>=22.0.0` floor.
- **What it replaces or adds in our repo:** Directly closes **Gap 3 (Write-Only Team Memory)** and strengthens **Gap 4 (Lexical-Only BM25 & Coarse Context Budgeting)** by providing a zero-dep TypeScript memory lifecycle and retrieval engine (`rankBm25`, `multihopSearch`, `fitBudget`, `pathTagsOf`, `asOf`/`temporalBoost`, `calculateStrength`, `PRODUCTION_STRENGTH`, `applyOutcome`, `resolveConfidence` across `verified|observed|inferred|stale`, plus `SessionHandoff` and `Card` lease primitives in `src/index.ts`, `src/entry/search.ts`, `src/base/memory/strength.ts`, `src/domain/search/bm25-search.ts`, and `src/store/sqlite/folder-files/mirrors.ts`) to read, rank, decay, budget-cap, and inject git-tracked `.ecc/memory/team/mem_*.md` entries into `packages/cli/src/commands/{plan,review-dimension,tdd-red,tdd-green,build-fix}.ts` and `memory-compact.ts`.
- **Adoption risk:**
  1. **Engine floor mismatch:** `hippo-memory` requires `node >=22.16.0` while our root `package.json` declares `>=22.0.0` under `.npmrc` `engine-strict=true` — *mitigation:* bump `engines.node` to `>=22.16.0` (aligned with current Node 22 LTS and `docker/Dockerfile.ecc-ci`).
  2. **`node:sqlite` ExperimentalWarning:** `src/entry/folder-search.ts` transitively loads `node:sqlite` (`DatabaseSync`), which emits a Node 22 experimental warning on stderr — *mitigation:* isolate/suppress `ExperimentalWarning` on CLI invocations (`--no-warnings=ExperimentalWarning`) and keep JSON outputs strictly on stdout or file paths.
  3. **Single-maintainer churn & surface bloat (`v3.46.0`, 812 stars):** Package also bundles UI/server/connector modules beyond our needs — *mitigation:* pin an exact version verified by `npm audit --audit-level=high && npm audit signatures`, wrap behind an internal adapter in `packages/core/src/memory/` so git-tracked `ecc.memory.v1` Markdown remains canonical (never committing binary `.db` files to git), and treat pure-TS absorption of `src/base/memory/strength.ts`, `src/domain/search/bm25-search.ts`, and `MEMORY_ENVELOPE.md` (`raw|distilled|superseded|archived` + HMAC `forgotten_values`) as the zero-dependency fallback if version churn proves unacceptable.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| claude-mem | `thedotmack/claude-mem` | `memory` | `ABSORB` | Absorb 3-layer progressive retrieval (`search`→`timeline`→`get_observations`) and bounded RRF single-term widening cap; reject adopt due to native `sharp`/`better-sqlite3`/tree-sitter + Bun daemon. |
| Mem0 | `mem0ai/mem0` | `memory` | `REJECT` | Requires raw LLM/embedding keys and external vector stores or native `better-sqlite3`, while 2026 algorithm gains are managed-only and OSS prompts target consumer chat personalization. |
| cognee | `topoteretes/cognee` | `memory` | `REJECT` | Python 3.10–3.14 graph/vector DB engine (`litellm`, `numpy`, `sqlalchemy`, raw keys/local models) incompatible with stateless Node 22 CI with no unique pattern over Graphiti/Hippo/Deja. |
| Graphiti (Zep) | `getzep/graphiti` | `memory` | `ABSORB` | Absorb bi-temporal fact validity (`valid_at`/`invalid_at` vs `created_at`/`expired_at`) and contradiction invalidation for `MemoryEntrySchema` and `memory-compact.ts`; reject adopt due to Python + external graph DB. |
| beads | `gastownhall/beads` | `memory` | `ABSORB` | Absorb zero-conflict base36 SHA-256 hash IDs, canonical slug `DeriveKey`, tiered compaction, and CAS update guards for `.ecc/memory/team/` and checkpointing; reject adopt due to Go + Dolt/CGO SQLite. |
| deja | `vshulcz/deja-vu` | `memory` | `ABSORB` | Absorb Git-backed team shards, `FileRef` HEAD blob-OID staleness demotion (`1.35/0.85/0.45`), trust promotion, retraction tombstones, and 1-tool MCP design; reject adopt due to Go binary + runtime download action. |
| Hippo | `kitfunso/hippo-memory` | `memory` | `ADOPT` | MIT pure-ESM TypeScript library with zero runtime deps and zero install scripts (Node 22 `node:sqlite`), directly closing write-only team memory (Gap 3) via offline BM25+strength+decay+budgeted recall. |
