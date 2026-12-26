# Master SDD Implementation Plan — `ecc-github-agents`

- **Target Codebase:** `ecc-github-agents` (pre-code OSS repository on `main`; existing governance files: `LICENSE`, `NOTICE`, `.gitignore`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`; net-new code, workflows, actions, templates, OCI Dockerfiles, and E2E tests created across Waves `0`–`3` per Section 2)
- **Posture:** Signed-Off Pre-Code SDD Gate — All `9` suite documents pass `check_sdd_spec.py docs/spec/ecc-github-agents --repo . --strict --public-repo` (`0E/0W`) and Architectural Decisions `D1`–`D8` are `LOCKED` (`2026-12-26`); zero production code files exist prior to execution kickoff.
- **Companion Parallel Plan:** [parallel-execution-plan.md](./parallel-execution-plan.md)

---

## 1. Verified Facts, Upstream Reconciliation & Assumptions

### 1.1 Verified Primary-Source Facts (`2026-12-26`)
- **Upstream Source Pin (`affaan-m/ECC` `v2.2.3`, MIT License):** `ecc-universal@2.2.3` on npm and upstream tree `74eeac40636ce1e5e54037a26f04f42b01526b75` / rev `88e768f5966094ce7ee163d205ce61c0a566ae31` (`72` agents: `4` reasoning-tier, `62` standard-tier, `6` fast-tier; `329` skills; `122` rules across `22` directories; `31` hook matchers across `8` events; `lean@1` 8,000-token context profile; BM25 `ROUTING_POLICY_VERSION = 13`).
- **Critical Upstream Packaging Gap (Caught Before Authoring):** Inspecting the `ecc-universal@2.2.3` npm package `files` array proved it bundles `agents/`, `skills/`, `rules/`, `hooks/`, `manifests/`, `schemas/`, `scripts/lib/`, `scripts/hooks/`, `scripts/ci/scan-supply-chain-iocs.js`, and `scripts/ci/validate-skills.js`, while **omitting** four pipeline-critical files:
  1. `scripts/ci/validate-workflow-security.js` (10-rule GitHub Actions security gate)
  2. `scripts/ci/check-unicode-safety.js` (Trojan Source BiDi / control-char scanner)
  3. `workflows/orch-review.workflow.js` (`FINDINGS_SCHEMA`, `VERDICT_SCHEMA`, `file::evidence` dedup, `REFUTE_MIN_CONFIDENCE = 0.8` fail-closed skeptic)
  4. `config/project-stack-mappings.json` (deterministic stack-to-overlay mapping)
- **Architectural Resolution:** `packages/core` [new] implements strict TypeScript equivalents with 100% behavioral parity for all four omitted modules plus `ecc.pipeline.state.v1`, `ecc.memory.v1`, `ecc.state-store.v1`, `config-protection.js` basename guards, and BM25 `lean@1` skill routing. The OCI runner image (`docker/Dockerfile.ecc-ci` [new]) bundles `ecc-universal@2.2.3` for the `72` agents, `329` skills, `122` rules, `hooks/`, and manifests, exposing them via `ECC_ASSETS_DIR`.
- **Empirically Probed Local Toolchain:** `node v22.23.1` (native `node --test`), `npm 10.9.8`, `docker 29.9.1` (daemon active, `buildx v0.38.0`), `python3 3.13.18`, `git 2.98`, `gh 2.108.0`, `jq`.
- **Pinned Third-Party GitHub Action SHAs (Verified Against Release Tags):**

| Action | Release Tag | Pinned 40-Char SHA |
|---|---|---|
| `actions/checkout` | `v7.0.1` | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | `v7.2.0` | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| `actions/create-github-app-token` | `v3.5.0` | `acaece7d8da19e4b5d04e168913c70a76932682e` |
| `actions/upload-artifact` | `v7.0.2` | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| `actions/download-artifact` | `v8.0.2` | `9000827ccba6bdab643e8b6fd33ac0654aef8333` |
| `actions/github-script` | `v9.0.0` | `3a2844b7e9c422d3c10d287c895573f7108da1b3` |
| `step-security/harden-runner` | `v2.24.1` | `2729a7c62761011636927c1fdd6ae297c79cf96c` |
| `github/codeql-action/upload-sarif` | `codeql-bundle-v2.27.7` | `85fbd84f16fa50e45d9220231f4d97196476e3bf` |
| `affaan-m/agentshield` | `v1.6.0` | `b0891303bdcd6037376a94263d45cfd2ff3dfb98` |
| `docker/setup-qemu-action` | `v4.4.0` | `99012661954931238ded8c8b007157a8430204e1` |
| `docker/setup-buildx-action` | `v4.4.1` | `f87e5991a6d7451dcb8d9637bfbc97413f497069` |
| `docker/login-action` | `v4.8.0` | `8aa5831fb8d48d8f76594c7ddde61ae58019f550` |
| `docker/build-push-action` | `v7.4.0` | `c3c9e263c25d99ce0380d002d59b67737d91b0dc` |
| `sigstore/cosign-installer` | `v4.1.4` | `881c63bd87e38389154debd8331404ce7ca8a3ab` |
| `anchore/sbom-action` | `v0.24.4` | `dfcb83b97731532d72be422cbc51ee64adb6fd56` |
| `softprops/action-gh-release` | `v3.1.1` | `4b16ca36ffa01f3b44351ceb81325d21f48602d5` |

### 1.2 Explicit Assumptions
- **A1 (Offline-Capable CI & Local Verification):** Waves `0`–`3` compile, lint, unit-test, and execute real-shell CLI-to-Gateway E2E tests completely offline using the gateway's `mock` provider with an ephemeral loopback `127.0.0.1` local-JWKS `oidc` server (plus `dev-loopback` in non-CI local unit tests), without requiring live cloud LLM credentials, GitHub org-admin secrets, or GHCR push access.
- **A2 (Pure-JS `--ignore-scripts` Compatibility):** Runtime and dev dependencies are pure JavaScript/TypeScript (`zod`, `js-yaml`, `jose`, `typescript`, `eslint`, `c8`; zero native `node-gyp` addons) so `npm ci --ignore-scripts` succeeds deterministically on Linux and macOS.
- **A3 (External Publishing Boundary):** Tag-triggered npm provenance publishing, GHCR multi-arch OCI image push, Cosign signing, and GitHub App installation require live GitHub remote credentials and are verified structurally offline while flagged under `Pending Manual Verification` until the maintainer publishes a release tag.

---

## 2. Variable Wave & Spec Topology (`4` Waves × `1 / 3 / 2 / 1` Specs = `7` Component Specs)

| Wave | Spec ID | Spec Document | Rationale for Wave / Split | Draft Score | Final Score | Verdict |
|---|---|---|---|---:|---:|---|
| **Wave 0** | `W0-S1` | [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md) | Serial foundation (**Lane 0**): root npm workspace config, shared `@ecc-github-agents/core` schemas/validators/guards/BM25 router, `scripts/sanitize-check.sh`, golden test fixtures | `7.6/10` | `9.6/10` | **GO** |
| **Wave 1** | `W1-S1` | [spec-w1-oidc-llm-gateway.md](./spec-w1-oidc-llm-gateway.md) | Independent HTTP Gateway (**Lane 1A**, parallel with `W1-S2`, `W1-S3`): OIDC `RS256` verification, pluggable provider adapters (`anthropic`, `openai-compatible`, `vertex-anthropic`, `bedrock-anthropic`, `mock`), USD caps, redaction, JSONL `LedgerStore` | `7.5/10` | `9.6/10` | **GO** |
| **Wave 1** | `W1-S2` | [spec-w1-ecc-ci-runtime-and-sdk.md](./spec-w1-ecc-ci-runtime-and-sdk.md) | Independent CLI & ESM SDK (**Lane 1B**, parallel with `W1-S1`, `W1-S3`): `ecc-ci` 9 subcommands (`plan`, `tdd-red`, `tdd-green`, `build-fix`, `static-gates`, `review-dimension`, `verify-findings`, `memory-compact`, `init`), `ECC_ASSETS_DIR` loader, context gate | `7.6/10` | `9.5/10` | **GO** |
| **Wave 1** | `W1-S3` | [spec-w1-reusable-workflows-actions-and-templates.md](./spec-w1-reusable-workflows-actions-and-templates.md) | Independent GitHub adoption layer (**Lane 1C**, parallel with `W1-S1`, `W1-S2`): `4` reusable `workflow_call` workflows, `3` standalone Composite Actions, `4` thin caller templates, workflow security/syntax test suite | `7.7/10` | `9.6/10` | **GO** |
| **Wave 2** | `W2-S1` | [spec-w2-immutable-oci-containers.md](./spec-w2-immutable-oci-containers.md) | Independent OCI packaging (**Lane 2A**, parallel with `W2-S2`): multi-stage non-root `Dockerfile.ecc-ci` (with `ecc-universal@2.2.3`) & `Dockerfile.ecc-gateway`, `.dockerignore`, local `docker-compose.local.yml`, read-only container smoke tests | `7.5/10` | `9.5/10` | **GO** |
| **Wave 2** | `W2-S2` | [spec-w2-real-shell-e2e-and-chaos-suite.md](./spec-w2-real-shell-e2e-and-chaos-suite.md) | Independent real-shell E2E & chaos verification (**Lane 2B**, parallel with `W2-S1`): compiled CLI + loopback gateway (`127.0.0.1`) tests for RED/GREEN anti-fake, stall breaker, config-protection, symlink/BiDi rejection, skeptic fail-closed, `ecc-ci init` | `7.6/10` | `9.6/10` | **GO** |
| **Wave 3** | `W3-S1` | [spec-w3-ci-release-docs-and-oss-convergence.md](./spec-w3-ci-release-docs-and-oss-convergence.md) | Serial convergence (**Lane 3**): self-hosting `.github/workflows/ci.yml`, tag-triggered `.github/workflows/release.yml` (npm provenance + GHCR + Cosign + SPDX SBOM), `AGENTS.md`, `CHANGELOG.md`, `README.md`, `docs/{ADOPTION,ARCHITECTURE,SECURITY}.md` | `7.7/10` | `9.6/10` | **GO** |

---

## 3. Target Architecture & Cross-Spec Dependency DAG

```mermaid
flowchart LR
  subgraph W0["Wave 0: Core Contracts & Security Foundation (Serial)"]
    W0S1["W0-S1 (Lane 0)<br/>packages/core + root workspace<br/>scripts/sanitize-check.sh + fixtures"]
  end

  G01{"Sync Gate 0 -> 1<br/>npm ci --ignore-scripts + build + lint<br/>+ core >=80% cov + sanitize-check"}

  subgraph W1["Wave 1: Runtime Services & GitHub Surfaces (3 Disjoint Lanes)"]
    W1S1["W1-S1 (Lane 1A)<br/>packages/gateway<br/>OIDC RS256 + Pluggable LLMs + Ledger"]
    W1S2["W1-S2 (Lane 1B)<br/>packages/cli<br/>ecc-ci 9 Subcommands + init + SDK"]
    W1S3["W1-S3 (Lane 1C)<br/>reusable-agent-*.yml + actions/**<br/>templates/** + tests/workflows/**"]
  end

  G12{"Sync Gate 1 -> 2<br/>All workspace builds + lint + >=80% cov<br/>+ 10-rule workflow validator 0 violations"}

  subgraph W2["Wave 2: Containers & Real-Shell Chaos E2E (2 Disjoint Lanes)"]
    W2S1["W2-S1 (Lane 2A)<br/>docker/** + .dockerignore<br/>Non-Root :ro OCI Images + Compose"]
    W2S2["W2-S2 (Lane 2B)<br/>tests/e2e/**<br/>Compiled CLI <-> Loopback Gateway Chaos"]
  end

  G23{"Sync Gate 2 -> 3<br/>Docker builds + :ro smoke + Full E2E Suite"}

  subgraph W3["Wave 3: CI, Release Engineering & OSS Convergence (Serial)"]
    W3S1["W3-S1 (Lane 3)<br/>ci.yml + release.yml + AGENTS.md<br/>docs/{ADOPTION,ARCHITECTURE,SECURITY}.md"]
  end

  W0S1 --> G01
  G01 --> W1S1
  G01 --> W1S2
  G01 --> W1S3
  W1S1 --> G12
  W1S2 --> G12
  W1S3 --> G12
  G12 --> W2S1
  G12 --> W2S2
  W2S1 --> G23
  W2S2 --> G23
  G23 --> W3S1
```

### Three-Plane Isolation & 4 Non-Bypassable Human Gates
1. **Plane 1 (Untrusted Analysis):** Zero LLM secrets, read-only token, runs AgentShield SARIF + immutable `ecc-ci static-gates` (`--network=none`, `:ro`) + bounded diff extractor.
2. **Plane 2 (Trusted Control Plane):** Default-branch checkout only, zero `Bash`/`Write`/`Edit` on all `33` reviewers, `file::evidence` dedup + `REFUTE_MIN_CONFIDENCE=0.8` skeptic -> fail-closed `action_required` Check Run (bot never submits `APPROVE`).
3. **Plane 3 (Trusted Autonomous Write Plane):** Same-repo `agent/issue-<N>` branches only, atomic non-force ref claim, `.git:ro` container mount, host-side config-protection & anti-skip-test guard, host-verified `RED != 0` before `GREEN`.
4. **4 Human Gates:** Gate 1 (`/approve-plan` / `agent:implement` + collaborator RBAC + `planSha256`), Gate 2 (CODEOWNER PR merge), Gate 3 (`ecc-memory/*` PR review for `.ecc/memory/team/`), Gate 4 (`agent:needs-human` on `attempt > 3`, repeated `errorHash` stall, or cumulative cost `>= $12.00`).

---

## 4. Architectural Decisions (Locked)

All `8` architectural decisions (`D1`–`D8`) are `LOCKED` (`2026-12-26`). Zero unresolved decisions remain.

| ID | Decision | Locked Choice | Rationale | Status |
|---|---|---|---|---|
| `D1` | Repository Name, License & Identity | `ecc-github-agents`, branch `main`, Apache-2.0 + `NOTICE` attributing `affaan-m/ECC` (MIT); repo-local OSS git identity with SSH signing; local commits only | Consistent OSS governance, clear attribution, strict isolation from corporate identities and irreversible remote pushes | **LOCKED** |
| `D2` | Composable OSS Import Surfaces | `4` SHA-pinnable surfaces: Reusable Workflows + thin templates, `3` Composite Actions, npm packages (`core`, `gateway`, `cli` + `ecc-ci init`), signed non-root OCI images | Maximizes consumer reuse (~80% drop-in adoption) without forcing all-or-nothing lock-in | **LOCKED** |
| `D3` | Unified TypeScript Stack & Pure-JS Deps | Node `22` LTS npm workspaces, TypeScript `5.x` (`strict`, `noUncheckedIndexedAccess`), `node --test` + `c8` (`>=80%` all metrics), ESLint 9, pure-JS deps (`zod`, `js-yaml`, `jose`) | Single canonical schema layer eliminates wire-contract drift and passes `npm ci --ignore-scripts` with zero native addons | **LOCKED** |
| `D4` | Zero-Key Runners & Pluggable OIDC Gateway | Runners use GitHub OIDC (`RS256`, `aud: ecc-llm-gateway`) exclusively; gateway supports `anthropic`, `openai-compatible`, `vertex-anthropic`, `bedrock-anthropic`, `mock` + loopback `dev-loopback` (rejected in `GITHUB_ACTIONS=true`) | Breaks Lethal Trifecta while allowing enterprises and sovereign local GPU servers to avoid single-vendor lock-in | **LOCKED** |
| `D5` | Anti-Green-Fake & Fail-Closed Guards | Host-side pre-test/pre-commit guards (`.git:ro`, protected paths + ECC config basenames, anti-skip, symlink ban), host-verified `RED != 0`, zero `Bash` on reviewers, skeptic `0.8` threshold, compiled real-shell E2E | Eliminates mocked-unit-only "Green Fakes, Broken Shell" failures and blocks LLM config weakening | **LOCKED** |
| `D6` | Zero `actions/cache` & Partitioned Persistence | Ban `actions/cache`; operational state in bot-authenticated `planSha256`-verified HTML comments; team memory in `.ecc/memory/team/mem_*.md` (`trust: "unreviewed"`); gateway append-only JSONL `LedgerStore` (`0o600`) | Prevents Actions cache poisoning, comment spoofing, and persistent memory poisoning with zero mandatory external DB | **LOCKED** |
| `D7` | 4 Non-Bypassable Human Gates & Bounded Breakers | Gate 1–4 enforced in code + workflows; atomic non-force branch claim; per-step USD caps + `$12.00` cumulative PR cap + `attempt > 3` + identical `errorHash` stall detection | Bounds spend, prevents infinite CI loops, and preserves human verification authority at every irreversible step | **LOCKED** |
| `D8` | OSS Sanitization & Release Engineering | Zero-dependency `scripts/sanitize-check.sh`, self-hosting `.github/workflows/ci.yml`, tag-triggered `.github/workflows/release.yml` (npm provenance + GHCR + Cosign + SPDX SBOM) | Automates supply-chain provenance and prevents accidental private/secret leaks on OSS release | **LOCKED** |

---

## 5. Non-Negotiable Invariants & Cross-Wave Rollback Matrix

| Wave / Spec | Instant Runtime Rollback | Code-Level Rollback Blast Radius |
|---|---|---|
| `W0-S1` | Pin downstream consumers to prior npm/git SHA; standalone pure functions carry zero runtime side effects | `packages/core/**`, root workspace config, `scripts/sanitize-check.sh`, `fixtures/**` |
| `W1-S1` | Switch `GATEWAY_PROVIDER=mock` or stop gateway container (fail-closed `503` halts autonomous LLM calls while static CI stays green) | `packages/gateway/**` |
| `W1-S2` | Pin OCI tag/digest or disable `ecc-ci` invocation in caller workflow | `packages/cli/**` |
| `W1-S3` | Remove or disable caller workflow in consumer repo; Composite Actions fail-open only if explicitly removed by CODEOWNER | `.github/workflows/reusable-agent-*.yml`, `actions/**`, `templates/**`, `tests/workflows/**` |
| `W2-S1` | Revert `ECC_IMAGE` pin to prior immutable `@sha256:` digest | `docker/**`, `.dockerignore` |
| `W2-S2` | Disable E2E job via branch filter while keeping unit/static gates active | `tests/e2e/**` |
| `W3-S1` | Revert release tag or disable `release.yml` workflow via GitHub Actions UI | `.github/workflows/{ci,release}.yml`, `AGENTS.md`, `CHANGELOG.md`, `README.md`, `docs/*.md` |
