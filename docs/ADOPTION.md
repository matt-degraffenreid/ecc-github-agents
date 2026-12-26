# Progressive Adoption Guide

`ecc-github-agents` is designed for incremental adoption. You can start with zero-LLM deterministic security actions in five minutes and expand to multi-dimension PR review or full issue-to-PR TDD automation when ready.

Always pin GitHub Actions and reusable workflows to an immutable 40-character release commit SHA and pin OCI container images to an immutable `@sha256:<64-hex>` digest from the [GitHub Releases](https://github.com/ecc-github-agents/ecc-github-agents/releases) page.

---

## Prerequisites

- **Level 1 (Composite Actions):** GitHub Actions runner with Docker (default `mode: docker`) or Node `>= 22.0.0` (`mode: node`). Zero LLM credentials or gateway infrastructure required.
- **Level 2 (PR Review):** A reachable HTTPS deployment of `@ecc-github-agents/gateway` (`ecc-llm-gateway`) with an upstream LLM provider credential (`anthropic`, `openai-compatible`, `vertex-anthropic`, or `bedrock-anthropic`).
- **Level 3 (Full TDD & Memory Compaction):** Level 2 plus a repository-scoped GitHub App (`ECC_APP_ID`, `ECC_APP_SLUG`, and `ECC_APP_PRIVATE_KEY` secret) so automation branches trigger normal branch-protection and CI checks cleanly.

---

## Level 1: Standalone Composite Actions (Zero LLM)

Start by adding deterministic security and anti-green-fake guards to any repository without configuring an LLM gateway.

### Option A: Scaffold with `ecc-ci init --preset minimal`

```bash
npm install --ignore-scripts --no-save @ecc-github-agents/cli

npx --no-install ecc-ci init \
  --target . \
  --preset minimal \
  --owner "<owner>" \
  --ref "<40-char-release-commit-sha>" \
  --image "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>"
```

This creates `.github/workflows/ecc-static-gates.yml` and `.ecc/config.json`, verified against `ecc-ci static-gates`.

### Option B: Wire Composite Actions Directly

| Composite Action | Inputs | Outputs | Purpose |
|---|---|---|---|
| `actions/static-gates` | `repo_path` (`.`), `ecc_image`, `mode` (`docker` \| `node`) | `violation_count` | Runs 10-rule workflow security (`WF01`–`WF10`) + Unicode BiDi scan (`--network=none`, `--read-only` in `docker` mode) |
| `actions/config-protection-guard` | `base_sha` (required), `repo_path` (`.`) | `checked_files_count` | Blocks edits to `.git/`, `.github/workflows/`, `.github/CODEOWNERS`, `.agentshield/`, `hooks/`, linter/formatter configs at any depth, `.env*` (except `.env.example`), symlinks, and skipped tests |
| `actions/red-proof-gate` | `manifest_path` (required), `test_command` (`npm test --`), `issue_number`, `repo_path` (`.`) | `test_file_count`, `red_exit_code` | Verifies `red-manifest.json` test-only git isolation and enforces non-zero RED test exit (`RED != 0`) without invoking a shell |

Example step pinning `actions/static-gates`:

```yaml
- name: Run ECC Static Security Gates
  uses: <owner>/ecc-github-agents/actions/static-gates@<40-char-release-commit-sha>
  with:
    repo_path: "."
    ecc_image: "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>"
    mode: "docker"
```

---

## Level 2: Reusable Multi-Dimension PR Review

Level 2 adds Three-Plane PR review: Plane 1 runs untrusted static gates and AgentShield SARIF uploads (safe on fork PRs with zero secrets); Plane 2 runs read-only dimension reviewers (`ECC_ALLOWED_TOOLS=NONE`) and a fail-closed `reasoning`-tier skeptic (`REFUTE_MIN_CONFIDENCE=0.8`), publishing an `action_required` Check Run when blocking issues remain (automation never submits `APPROVE`).

### Step 1: Deploy the OIDC LLM Gateway (`ecc-llm-gateway`)

GitHub Actions runners never store raw LLM API keys. Deploy the gateway behind HTTPS (Cloud Run, ECS, Kubernetes, or a hardened internal VM) and configure your chosen provider:

| `GATEWAY_PROVIDER` | Required Env Vars | Optional Overrides |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL_{FAST,STANDARD,REASONING}` |
| `openai-compatible` | `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_BASE_URL` | `OPENAI_COMPATIBLE_MODEL_{FAST,STANDARD,REASONING}` (supports vLLM, Ollama, LiteLLM, or OpenAI proxies) |
| `vertex-anthropic` | `VERTEX_PROJECT_ID`, `VERTEX_ACCESS_TOKEN` | `VERTEX_REGION` (`us-east5`), `VERTEX_BASE_URL`, `VERTEX_MODEL_*` |
| `bedrock-anthropic` | `AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` | `AWS_REGION` (`us-east-1`), `BEDROCK_BASE_URL`, `BEDROCK_MODEL_*` |
| `mock` | None | `ECC_MOCK_SCENARIO` (offline deterministic testing) |

Required production gateway security settings:

```bash
GATEWAY_AUTH_MODE=oidc
GATEWAY_ALLOWED_REPOS="my-org/repo-a,my-org/repo-b"
# Optional: restrict to exact caller workflow refs
GATEWAY_ALLOWED_WORKFLOWS="my-org/repo-a/.github/workflows/ecc-review.yml@refs/heads/main"
GATEWAY_OIDC_AUDIENCE=ecc-llm-gateway
GATEWAY_DAILY_USD_CAP=250
GATEWAY_PR_USD_CAP=12
GATEWAY_RPM_LIMIT=120
GATEWAY_LEDGER_PATH=/var/lib/ecc-ledger/usage.jsonl
```

For local hardened container testing (strictly bound to `127.0.0.1:8787`, read-only rootfs, dropped capabilities):

```bash
GATEWAY_ALLOWED_REPOS="my-org/repo-a" \
GATEWAY_PROVIDER="mock" \
docker compose -f docker/docker-compose.local.yml up -d
```

### Step 2: Configure Repository Variables

Set these GitHub Actions **Variables** in your consumer repository (`Settings -> Secrets and variables -> Actions -> Variables`):

- `ECC_CI_IMAGE`: `ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>`
- `ECC_LLM_GATEWAY_URL`: `https://gateway.example.com`
- `ECC_LLM_GATEWAY_HOST`: `gateway.example.com:443`
- `ECC_APP_SLUG`: `ecc-automation` (or your GitHub App slug)

### Step 3: Scaffold the PR Review Workflow

```bash
npx --no-install ecc-ci init \
  --target . \
  --preset review-only \
  --owner "<owner>" \
  --ref "<40-char-release-commit-sha>" \
  --image "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>" \
  --gateway-url "https://gateway.example.com"
```

Alternatively, copy [templates/workflows/agent-review-pr.yml](../templates/workflows/agent-review-pr.yml) into `.github/workflows/` and replace `<owner>` and the 40-char SHA placeholder with your pinned release commit SHA.

---

## Level 3: Full Issue-to-PR TDD & Memory Compaction

Level 3 enables the complete autonomous SDLC loop: Issue Planning (`reusable-agent-plan.yml`), RED-before-GREEN TDD + bounded self-healing (`reusable-agent-tdd.yml`), PR Review (`reusable-agent-review.yml`), and Post-Merge Team Memory Compaction (`reusable-agent-memory.yml`).

### Step 1: Create and Install a Repository-Scoped GitHub App

1. Create a GitHub App (for example, `ecc-automation`) with minimal repository permissions:
   - **Contents:** Read & write (for `agent/issue-<N>` and `ecc-memory/<sha>` branches)
   - **Issues:** Read & write (for canonical plan comments, labels, and Gate 4 escalations)
   - **Pull requests:** Read & write (for opening draft/ready PRs)
   - **Actions:** Read-only (for bounded CI self-heal log correlation)
2. Install the App only on target repositories.
3. Store `ECC_APP_ID` and `ECC_APP_SLUG` as Actions Variables, and store the generated PEM key in the Actions Secret `ECC_APP_PRIVATE_KEY`.

### Step 2: Scaffold All Four Workflows

```bash
npx --no-install ecc-ci init \
  --target . \
  --preset full \
  --owner "<owner>" \
  --ref "<40-char-release-commit-sha>" \
  --image "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>" \
  --gateway-url "https://gateway.example.com"
```

This creates `.github/workflows/ecc-plan.yml`, `ecc-tdd-implement.yml`, `ecc-review.yml`, `ecc-memory-compact.yml`, and `.ecc/config.json`. Use `--dry-run` to preview files or `--force` to overwrite existing files.

### Step 3: Operating the 4 Human Gates

1. **Gate 1 (Plan Approval):** Open or label an issue to trigger planning. Review the bot-authored canonical plan comment, then comment `/approve-plan` (requires collaborator write/maintain/admin RBAC; verified against canonical `planSha256`) to apply `agent:implement`.
2. **Gate 2 (PR Merge):** Review the generated PR and Check Run verdict. CODEOWNERS merge the PR manually; automation never submits `APPROVE`.
3. **Gate 3 (Team Memory Sign-Off):** After merges to `main`, `reusable-agent-memory.yml` opens an `ecc-memory/<short-sha>` PR writing `.ecc/memory/team/mem_*.md` entries tagged `trust: "unreviewed"`. Humans review and merge or close.
4. **Gate 4 (Circuit-Breaker Escalation):** If CI self-healing exceeds `max_heal_attempts` (`3`), repeats an identical `errorHash`, or reaches `max_pr_cost_usd` (`12.0`), the pipeline stops automatically and applies `agent:needs-human`.

---

## Verifying Signed OCI Images & npm Provenance

Before pinning a new release digest in repository variables, verify the Sigstore Cosign signature against the tagged release workflow identity:

```bash
cosign verify "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  --certificate-identity-regexp "^https://github\\.com/<owner>/ecc-github-agents/\\.github/workflows/release\\.yml@refs/tags/v0\\.1\\.0$"
```

For npm installations, always enforce signature verification and script suppression:

```bash
npm ci --ignore-scripts
npm audit --audit-level=high
npm audit signatures
```

---

## Programmatic ESM SDK Usage

Embed validators, the gateway server, or CLI command functions directly in Node `>= 22` tooling:

- `@ecc-github-agents/core`: `validateWorkflowSecurity`, `scanUnicodeSafety`, `checkConfigProtection`, `redactSecrets`, `dedupAndSynthesizeVerdict`, `selectSkills`, `detectProjectStacks`.
- `@ecc-github-agents/gateway`: `loadGatewayConfig`, `createGatewayServer`, `OidcVerifier`, `JsonlLedgerStore`.
- `@ecc-github-agents/cli`: `runStaticGates`, `runPlan`, `runTddRed`, `runTddGreen`, `runBuildFix`, `runReviewDimension`, `runVerifyFindings`, `runMemoryCompact`, `runInit`, `GatewayClient`, `EccAssetLoader`, `ContextGate`.

See [ARCHITECTURE.md](ARCHITECTURE.md) for data contracts and [SECURITY.md](SECURITY.md) for threat-model controls.
