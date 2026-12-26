# `ecc-github-agents`

Open-source, event-driven GitHub Agents Automation Pipeline implementing the `affaan-m/ECC` (`v2.2.3`) harness architecture for production CI/CD with **Three-Plane Isolation**, zero raw LLM provider keys on CI runners, deterministic anti-green-fake verification, and four composable import surfaces.

## Composable OSS Import Surfaces

Adopt a single deterministic guard or the full issue-to-PR autonomous SDLC pipeline via pinned commit SHAs, npm packages, or signed OCI digests:

| Surface | Artifacts | Best For |
|---|---|---|
| **1. Standalone Composite Actions** | `actions/static-gates`, `actions/config-protection-guard`, `actions/red-proof-gate` | Zero-LLM workflow security gates, linter-protection, and RED-proof enforcement in any repo |
| **2. Reusable GitHub Workflows** | `.github/workflows/reusable-agent-{plan,tdd,review,memory}.yml` + `templates/workflows/*.yml` | Drop-in PR review, issue planning, TDD implementation, and post-merge memory compaction |
| **3. npm Packages & `ecc-ci` CLI** | `@ecc-github-agents/core`, `@ecc-github-agents/gateway`, `@ecc-github-agents/cli` (`ecc-ci`) | Custom CI integration, programmatic ESM SDK usage, and `ecc-ci init` scaffolding |
| **4. Signed Non-Root OCI Images** | `ghcr.io/<owner>/ecc-ci-runner` (`ecc-universal@2.2.3` bundled) & `ghcr.io/<owner>/ecc-llm-gateway` | Immutable `@sha256:`-pinned, `--read-only`, `--cap-drop=ALL`, UID `10001` execution |

## Architecture Overview

```mermaid
flowchart LR
  subgraph P1["Plane 1: Untrusted Analysis (Zero Secrets)"]
    SG["ecc-ci static-gates (--network=none, :ro)<br/>10-Rule Workflow + Unicode BiDi + AgentShield SARIF"]
    DIFF["Bounded Diff & Stack Context Extractor"]
  end

  subgraph P2["Plane 2: Trusted Control Plane (Read-Only Reviewers)"]
    REV["Dimension Reviewers (ECC_ALLOWED_TOOLS=NONE)<br/>Zero Bash / Write / Edit"]
    SK["Fail-Closed Skeptic (reasoning tier)<br/>REFUTE_MIN_CONFIDENCE = 0.8 -> Check Run"]
  end

  subgraph P3["Plane 3: Trusted Write Plane (Same-Repo Only)"]
    TDD["ecc-ci plan -> tdd-red -> red-proof-gate (RED!=0)<br/>-> tdd-green -> config-protection-guard -> build-fix"]
    MEM["ecc-ci memory-compact -> ecc-memory/* PR (trust: unreviewed)"]
  end

  subgraph GW["OIDC LLM Gateway (@ecc-github-agents/gateway)"]
    OIDC["RS256 OIDC + Repo/Workflow Allowlist<br/>USD Caps + Redaction + 0o600 JSONL Ledger"]
    PROV["anthropic | openai-compatible<br/>vertex-anthropic | bedrock-anthropic | mock"]
  end

  P1 --> P2
  P2 -->|"OIDC JWT (aud: ecc-llm-gateway)"| OIDC
  P3 -->|"OIDC JWT (aud: ecc-llm-gateway)"| OIDC
  OIDC --> PROV
```

- **Four Non-Bypassable Human Gates:** Gate 1 (collaborator `/approve-plan` verified against canonical `planSha256`), Gate 2 (CODEOWNER PR merge; automation never submits `APPROVE`), Gate 3 (human PR review for `.ecc/memory/team/`), and Gate 4 (`agent:needs-human` escalation on `attempt > 3`, repeated `errorHash` stall, or `$12.00` cumulative cost cap).

## Local Quickstart

Requires **Node `>= 22.0.0`** (and optionally Docker for OCI container verification). Dependencies are 100% pure JavaScript/TypeScript with zero native `node-gyp` builds.

```bash
# 1. Install dependencies with lifecycle scripts disabled
npm ci --ignore-scripts

# 2. Build, typecheck, lint, and run unit tests (>= 80% coverage on all metrics)
npm run build
npm run typecheck
npm run lint
npm test

# 3. Run offline 10-rule workflow security & Unicode BiDi gates on this repo
node packages/cli/dist/bin/ecc-ci.js static-gates --repo .

# 4. Run workflow security/syntax/action behavior tests and OSS sanitizer
npm run test:workflows
npm run sanitize

# 5. Run real-shell compiled CLI <-> loopback OIDC JWKS E2E & chaos suite
GITHUB_ACTIONS=true npm run test:e2e

# 6. Build and verify non-root :ro OCI images (requires local Docker daemon)
bash docker/smoke-test.sh
```

### Scaffold a Consumer Repository (`ecc-ci init`)

```bash
node packages/cli/dist/bin/ecc-ci.js init \
  --target /path/to/consumer-repo \
  --preset review-only \
  --owner "<owner>" \
  --ref "<40-char-release-commit-sha>" \
  --image "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>" \
  --gateway-url "https://gateway.example.com"
```

Presets: `minimal` (`.github/workflows/ecc-static-gates.yml` + `.ecc/config.json`), `review-only` (`.github/workflows/ecc-review.yml` + `.ecc/config.json`), and `full` (plan, TDD implement, PR review, memory compaction + `.ecc/config.json`).

## CLI Subcommands (`ecc-ci`)

- `ecc-ci static-gates --repo <dir> [--json]` — Offline 10-rule workflow validator + Unicode BiDi scan.
- `ecc-ci plan --repo <dir> --issue-json <file> --out-plan <file> --out-telemetry <file>` — Read-only repo analysis, BM25 `lean@1` skill routing, canonical `planSha256` plan.
- `ecc-ci tdd-red --repo <dir> --spec <file> --out-manifest <file> --out-telemetry <file>` — Generates failing tests strictly inside test paths.
- `ecc-ci tdd-green --repo <dir> --spec <file> --red-manifest <file> --out-telemetry <file>` — Minimal GREEN implementation guarded by path/config/anti-skip checks.
- `ecc-ci build-fix --repo <dir> --failure-log <file> --out-telemetry <file>` — Bounded self-heal with `errorHash` stall detection.
- `ecc-ci review-dimension --context <file> --rules-dir <dir> --out <file>` — Zero-tool (`ECC_ALLOWED_TOOLS=NONE`) single-dimension PR review.
- `ecc-ci verify-findings --barrier-dir <dir> --out <file>` — `file::evidence` dedup and fail-closed `reasoning`-tier skeptic (`0.8` min confidence).
- `ecc-ci memory-compact --diff <file> --memory-dir <dir> --enforce-schema ecc.memory.v1` — Post-merge `ecc.memory.v1` compaction (`trust: "unreviewed"`).
- `ecc-ci init --target <dir> [--preset minimal|review-only|full]` — Generates SHA-pinned consumer workflows that pass `ecc-ci static-gates`.

## Security Highlights

- **Zero Raw LLM Keys on CI Runners:** GitHub runners mint short-lived `RS256` OIDC JWTs (`aud: ecc-llm-gateway`) verified against JWKS plus `GATEWAY_ALLOWED_REPOS` / `GATEWAY_ALLOWED_WORKFLOWS`.
- **Zero `pull_request_target` & Zero `actions/cache`:** Eliminates pwn-request and Actions cache poisoning primitives by construction.
- **Anti-Green-Fake Host Guards:** `.git` mounted `:ro` inside containers; host-side `config-protection-guard` blocks linter/workflow weakening, symlinks, and skipped tests; `red-proof-gate` enforces host-verified `RED != 0` before `GREEN`.
- **Supply-Chain Provenance:** `npm ci --ignore-scripts`, `npm audit --audit-level=high && npm audit signatures`, npm `--provenance`, Cosign keyless OCI signing, and SPDX SBOMs on release tags.

## Documentation

- **Progressive Adoption Guide:** [docs/ADOPTION.md](docs/ADOPTION.md)
- **System Architecture & Schemas:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **Security Threat Model & Controls:** [docs/SECURITY.md](docs/SECURITY.md)
- **Agent & Maintainer Guide:** [AGENTS.md](AGENTS.md)
- **Release History:** [CHANGELOG.md](CHANGELOG.md)
- **Vulnerability Disclosure & Governance:** [SECURITY.md](SECURITY.md) | [CONTRIBUTING.md](CONTRIBUTING.md) | [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **Workspace Packages:** [packages/core](packages/core/README.md) | [packages/gateway](packages/gateway/README.md) | [packages/cli](packages/cli/README.md)
- **Signed-Off SDD Specifications:** [docs/spec/ecc-github-agents/master-plan.md](docs/spec/ecc-github-agents/master-plan.md)

## Attribution & License

Licensed under the [Apache License, Version 2.0](LICENSE).

Portions of the agent taxonomy, skill/rule manifests, workflow security rule contracts, and memory/state schema conventions are adapted from or interoperate with [Everything Claude Code (`affaan-m/ECC`)](https://github.com/affaan-m/ECC) (`v2.2.3`, MIT License). See [NOTICE](NOTICE) for full third-party attribution.
