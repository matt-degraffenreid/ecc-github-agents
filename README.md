# ecc-github-agents

`ecc-github-agents` is an open-source, event-driven GitHub Actions automation
pipeline that implements the `affaan-m/ECC` (`v2.2.3`) harness architecture.
It is built for repository maintainers and platform engineers who want
automated pull request (PR) review, issue planning, and test-driven development
(TDD) workflows without exposing raw large language model (LLM) provider keys
on CI runners.

This README shows how to verify the repository locally and scaffold hardened
workflows in a consumer repository. It doesn't cover production gateway
deployment or the full threat model; see the
[Progressive adoption guide](docs/ADOPTION.md) and
[Security architecture and controls](docs/SECURITY.md).

## Composable import surfaces

You can adopt a single deterministic guard or the full issue-to-PR pipeline by
using pinned commit SHAs, npm packages, or signed Open Container Initiative
(OCI) digests. The following table lists the four import surfaces:

| Surface | Artifacts | Best for |
| --- | --- | --- |
| Standalone composite actions | `actions/static-gates`, `actions/config-protection-guard`, `actions/red-proof-gate` | Zero-LLM workflow security checks, linter protection, and failing-test proof in any repository. |
| Reusable GitHub workflows | `.github/workflows/reusable-agent-{plan,tdd,review,memory}.yml` and `templates/workflows/*.yml` | Drop-in PR review, issue planning, TDD implementation, and post-merge memory compaction. |
| npm packages and `ecc-ci` CLI | `@ecc-github-agents/core`, `@ecc-github-agents/gateway`, `@ecc-github-agents/cli` (`ecc-ci`) | Custom CI integration, programmatic ECMAScript module (ESM) SDK usage, and `ecc-ci init` scaffolding. |
| Signed non-root OCI images | `ghcr.io/OWNER/ecc-ci-runner` (bundles `ecc-universal@2.2.3`) and `ghcr.io/OWNER/ecc-llm-gateway` | Immutable `@sha256:`-pinned, `--read-only`, `--cap-drop=ALL`, UID `10001` execution. |

## Architecture overview

The pipeline isolates untrusted code analysis from trusted control and write
operations across three planes, backed by an OpenID Connect (OIDC) LLM gateway:

- **Plane 1 (Untrusted analysis, zero secrets):** Runs `ecc-ci static-gates`
  (10-rule workflow security validation and Unicode bidirectional (BiDi) checks)
  in a read-only, `--network=none` container, extracts bounded diff and stack
  context, and runs AgentShield Static Analysis Results Interchange Format
  (SARIF) scanning in `reusable-agent-review.yml`.
- **Plane 2 (Trusted control plane, read-only reviewers):** Runs dimension
  reviewers with `ECC_ALLOWED_TOOLS=NONE` (no `Bash`, `Write`, or `Edit`
  access), followed by a fail-closed `reasoning`-tier skeptic
  (`REFUTE_MIN_CONFIDENCE = 0.8`) that posts a GitHub Check Run.
- **Plane 3 (Trusted write plane, same-repository only):** Runs the
  `ecc-ci plan`, `tdd-red`, `red-proof-gate` (`RED != 0`), `tdd-green`,
  `config-protection-guard`, and `build-fix` loop, plus `ecc-ci memory-compact`
  to open `ecc-memory/*` PRs marked `trust: unreviewed`.
- **OIDC LLM gateway (`@ecc-github-agents/gateway`):** Verifies `RS256` OIDC
  JSON Web Tokens (`aud: ecc-llm-gateway`) against repository and workflow
  allowlists, enforces USD cost caps, redacts secrets, writes a `0o600` JSON
  Lines (JSONL) ledger, and routes requests to five providers: `anthropic`,
  `openai-compatible`, `vertex-anthropic`, `bedrock-anthropic`, and `mock`.

Four non-bypassable human gates govern automated changes:

- **Gate 1:** A collaborator approves a plan with `/approve-plan`, verified
  against the canonical `planSha256` digest.
- **Gate 2:** A CODEOWNER merges the PR; automation never submits `APPROVE`.
- **Gate 3:** A human reviews PRs targeting `.ecc/memory/team/`.
- **Gate 4:** Automation escalates with the `agent:needs-human` label when
  `attempt > 3`, an `errorHash` stalls across retries, or cumulative cost hits
  the `$12.00` cap.

```mermaid
flowchart LR
  subgraph P1["Plane 1: Untrusted Analysis (Zero Secrets)"]
    SG["ecc-ci static-gates (--network=none, :ro)<br/>10-Rule Workflow + Unicode BiDi"]
    AS["AgentShield SARIF (reusable-agent-review.yml)"]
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

## Before you begin

Before you run the local verification steps, confirm that you have the
following tools:

- Node.js 22.0.0 or later (all dependencies are pure JavaScript or TypeScript
  with no native `node-gyp` builds)
- Optional: Docker, if you want to build and verify the non-root OCI images

## Verify the repository locally

Follow these steps from the repository root to install dependencies, run the
test suites, and check the static security gates:

1. Install dependencies with lifecycle scripts disabled:

   ```bash
   npm ci --ignore-scripts
   ```

2. Build all workspaces, run typechecks and ESLint, and run unit tests (the
   coverage gate requires at least 80% on all metrics):

   ```bash
   npm run build
   npm run typecheck
   npm run lint
   npm test
   ```

3. Run the offline 10-rule workflow security and Unicode BiDi gates on this
   repository:

   ```bash
   node packages/cli/dist/bin/ecc-ci.js static-gates --repo .
   ```

   Confirm that the command exits `0` and prints a summary line similar to the
   following:

   ```text
   STATIC_GATES_OK files=42 workflows=6 violations=0
   ```

4. Run the workflow security, syntax, and action behavior tests, followed by
   the open-source sanitizer:

   ```bash
   npm run test:workflows
   npm run sanitize
   ```

5. Run the end-to-end (E2E) and chaos test suite against the local loopback
   OIDC JSON Web Key Set (JWKS) server:

   ```bash
   GITHUB_ACTIONS=true npm run test:e2e
   ```

6. Optional: If you have a local Docker daemon running, build and verify the
   non-root, read-only OCI images:

   ```bash
   bash docker/smoke-test.sh
   ```

## Scaffold a consumer repository

After you build the workspace, generate SHA-pinned workflows and
`.ecc/config.json` in a target repository by running the following command:

```bash
node packages/cli/dist/bin/ecc-ci.js init \
  --target TARGET_DIR \
  --preset review-only \
  --owner OWNER \
  --ref COMMIT_SHA \
  --image "ghcr.io/OWNER/ecc-ci-runner@sha256:IMAGE_DIGEST" \
  --gateway-url GATEWAY_URL
```

Replace the following:

- `TARGET_DIR`: the path to the consumer repository.
- `OWNER`: the GitHub user or organization hosting the reusable workflows and
  OCI images.
- `COMMIT_SHA`: the 40-character lowercase hexadecimal release commit SHA.
- `IMAGE_DIGEST`: the 64-character lowercase hexadecimal SHA-256 digest of the
  `ecc-ci-runner` image.
- `GATEWAY_URL`: the HTTPS URL of your `ecc-llm-gateway` deployment, for
  example `https://gateway.example.com`.

The command prints a JSON summary of the generated files:

```json
{
  "ok": true,
  "preset": "review-only",
  "targetDir": "/path/to/consumer-repo",
  "dryRun": false,
  "files": [
    ".github/workflows/ecc-review.yml",
    ".ecc/config.json"
  ]
}
```

The `--preset` flag supports three configurations:

- `minimal`: creates `.github/workflows/ecc-static-gates.yml` and
  `.ecc/config.json`.
- `review-only`: creates `.github/workflows/ecc-review.yml` and
  `.ecc/config.json`.
- `full`: creates `.github/workflows/ecc-plan.yml`,
  `.github/workflows/ecc-tdd-implement.yml`,
  `.github/workflows/ecc-review.yml`,
  `.github/workflows/ecc-memory-compact.yml`, and `.ecc/config.json`.

## CLI subcommands

The `ecc-ci` CLI provides nine subcommands:

- `ecc-ci static-gates [--repo DIR] [--json]` — Runs the offline 10-rule
  workflow validator and Unicode BiDi scan.
- `ecc-ci plan --repo DIR --issue-json FILE --out-plan FILE --out-telemetry FILE`
  — Analyzes the repository read-only, routes skills with BM25 `lean@1`, and
  writes a canonical `planSha256` plan.
- `ecc-ci tdd-red --repo DIR --spec FILE --out-manifest FILE --out-telemetry FILE`
  — Generates failing tests strictly inside test paths.
- `ecc-ci tdd-green --repo DIR --spec FILE --red-manifest FILE --out-telemetry FILE`
  — Writes minimal passing code guarded by path, config, and anti-skip checks.
- `ecc-ci build-fix --repo DIR --failure-log FILE --out-telemetry FILE` — Runs
  bounded self-healing with `errorHash` stall detection.
- `ecc-ci review-dimension --context FILE --rules-dir DIR --out FILE` — Runs a
  zero-tool (`ECC_ALLOWED_TOOLS=NONE`) single-dimension PR review.
- `ecc-ci verify-findings --barrier-dir DIR --out FILE` — Deduplicates findings
  by `file::evidence` and runs the fail-closed `reasoning`-tier skeptic
  (`0.8` minimum confidence).
- `ecc-ci memory-compact --diff FILE --memory-dir DIR [--enforce-schema ecc.memory.v1]`
  — Compacts post-merge lessons into `ecc.memory.v1` entries marked
  `trust: "unreviewed"`.
- `ecc-ci init --target DIR [--preset {minimal|review-only|full}]` — Generates
  SHA-pinned consumer workflows that pass `ecc-ci static-gates`.

## Security highlights

The pipeline enforces the following security controls by default:

- **No raw LLM keys on CI runners:** GitHub runners mint short-lived `RS256`
  OIDC tokens (`aud: ecc-llm-gateway`) that the gateway verifies against JWKS
  and the `GATEWAY_ALLOWED_REPOS` and `GATEWAY_ALLOWED_WORKFLOWS` allowlists.
- **No `pull_request_target` or `actions/cache`:** Workflows forbid both
  triggers and caching primitives to prevent pwn-request and cache-poisoning
  attacks.
- **Anti-green-fake host guards:** Containers mount `.git` read-only. On the
  host, `config-protection-guard` blocks linter or workflow weakening,
  symlinks, and skipped tests, and `red-proof-gate` verifies `RED != 0` before
  the `GREEN` phase runs.
- **Supply-chain provenance:** Releases enforce `npm ci --ignore-scripts`,
  `npm audit --audit-level=high && npm audit signatures`, npm `--provenance`,
  Cosign keyless OCI signing, and SPDX software bills of materials (SBOMs).

## Documentation

For detailed guides, schemas, and governance documents, see the following
resources:

- [Progressive adoption guide](docs/ADOPTION.md)
- [System architecture and schemas](docs/ARCHITECTURE.md)
- [Security architecture and controls](docs/SECURITY.md)
- [Agent and maintainer guide](AGENTS.md)
- [Release history](CHANGELOG.md)
- [Security policy and vulnerability disclosure](SECURITY.md)
- [Contributing guide](CONTRIBUTING.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- Workspace package READMEs:
  [`@ecc-github-agents/core`](packages/core/README.md),
  [`@ecc-github-agents/gateway`](packages/gateway/README.md), and
  [`@ecc-github-agents/cli`](packages/cli/README.md)
- [Signed-off Spec-Driven Design (SDD) master plan](docs/spec/ecc-github-agents/master-plan.md)

## Attribution and license

This project is licensed under the [Apache License 2.0](LICENSE).

Portions of the agent taxonomy, skill and rule manifests, workflow security
rule contracts, and memory and state schemas are adapted from or interoperate
with [Everything Claude Code (`affaan-m/ECC`)](https://github.com/affaan-m/ECC)
(`v2.2.3`, MIT License). For full third-party attribution, see
[NOTICE](NOTICE).
