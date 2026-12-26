# Security Architecture, Controls & Incident Runbook

For private vulnerability reporting instructions, see the repository root [SECURITY.md](../SECURITY.md). This document details the threat model, deterministic security gates, containment boundaries, and incident kill-switch procedures implemented in `ecc-github-agents`.

---

## 1. Threat Model & Design Invariants

Autonomous CI coding agents face the **Lethal Trifecta**: untrusted external input (issues, PR diffs, fork branches) combined with privileged secrets and write/egress capability. `ecc-github-agents` breaks this triad structurally:

| Threat Vector | Mitigation Implemented |
|---|---|
| **Pwn-Request / Fork Secret Exfiltration** | `pull_request_target` banned (`WF02`); `workflow_run` PR head checkout banned (`WF01`); fork PRs execute Plane 1 static gates only (`trusted_llm_eligible=false`) |
| **Raw LLM Key Theft from CI Runners** | Zero provider keys on GitHub runners; runners authenticate with short-lived `RS256` GitHub OIDC JWTs (`aud: ecc-llm-gateway`) checked against `GATEWAY_ALLOWED_REPOS` |
| **GitHub Actions Cache Poisoning** | `actions/cache` (including `restore` and `save`) banned across all workflows (`WF06`) |
| **Prompt Injection -> Tool / Shell Execution** | All PR review dimensions enforce `ECC_ALLOWED_TOOLS=NONE` (zero `Bash`/`Write`/`Edit`); reviewers inspect bounded JSON diffs only and never execute PR code |
| **Anti-Green-Fake / Test & Linter Weakening** | `.git` mounted `:ro` inside write-plane containers; host `config-protection-guard` blocks linter/workflow/CODEOWNERS edits, symlinks, and skipped tests; host `red-proof-gate` verifies `RED != 0` before `GREEN` |
| **Trojan Source (BiDi) & Shell Injection** | `scanUnicodeSafety` rejects BiDi/zero-width/control codepoints (`WF10`); raw `${{ ... }}` expressions forbidden inside Bash `run:` and `github-script` bodies (`WF09` + workflow syntax tests) |
| **Comment Spoofing & Persistent Memory Poisoning** | Operational state comments accepted only from `github-actions[bot]` or `${appSlug}[bot]` with `planSha256` match; memory compaction writes `trust: "unreviewed"` entries via human-reviewed `ecc-memory/*` PRs |
| **Supply-Chain Lifecycle-Script Execution** | Pure-JS runtime/dev dependencies only; `npm ci --ignore-scripts` enforced everywhere (`WF05`), paired with `npm audit --audit-level=high && npm audit signatures` (`WF07`) |
| **Runaway LLM Spend / Infinite Self-Heal Loops** | Gateway synchronous USD caps (`GATEWAY_PR_USD_CAP`, `GATEWAY_DAILY_USD_CAP`, `402`), RPM throttling (`429`), `max_heal_attempts=3`, and identical `errorHash` stall detection (Gate 4) |

---

## 2. Ten-Rule Workflow Security Gate Matrix (`validateWorkflowSecurity`)

`@ecc-github-agents/core` enforces 10 deterministic security rules plus fail-closed YAML/size guards (`WF00`), run offline via `ecc-ci static-gates --repo .` and dogfooded against `.github/workflows/{ci,release,reusable-agent-*}.yml`, `actions/**`, and `templates/**`:

| Rule ID | Condition Blocked | Required Remediation |
|---|---|---|
| `WF00_SIZE_EXCEEDED` / `WF00_INVALID_YAML` | Workflow `> 1 MB`, invalid YAML under `JSON_SCHEMA`, or alias-expansion bomb (`>= 2` anchors & `>= 6` aliases) | Keep workflow valid JSON-schema YAML below `1 MB` without alias bombs |
| `WF01_WORKFLOW_RUN_HEAD_CHECKOUT` | `workflow_run` checking out `github.event.workflow_run.head_*` or `pull_requests[*].head.*` | Never check out untrusted PR head refs inside privileged `workflow_run` jobs |
| `WF02_NO_PULL_REQUEST_TARGET` | `pull_request_target` declared as string, array, or mapping trigger | Use `pull_request` with least-privilege permissions |
| `WF03_PERSIST_CREDENTIALS` | Any `actions/checkout` omitting `with.persist-credentials: false` | Explicitly set `persist-credentials: false` on every checkout step |
| `WF04_TOP_LEVEL_ID_TOKEN` | Top-level `permissions: write-all` or top-level `id-token: write` | Declare top-level `permissions: {}` and scope `id-token: write` to individual jobs only |
| `WF05_UNSAFE_INSTALL` | `npm ci`/`npm install`/`pnpm`/`bun` without `--ignore-scripts`, or `yarn` without `--mode=skip-build` | Always disable package lifecycle scripts during CI installs |
| `WF06_BANNED_ACTIONS_CACHE` | Any `actions/cache`, `actions/cache/restore`, or `actions/cache/save` reference | Remove Actions caching entirely |
| `WF07_AUDIT_SIGNATURES` | Workflow executes `npm audit` without pairing `npm audit signatures` | Run `npm audit signatures` alongside `npm audit` |
| `WF08_UNPINNED_ACTION` | External action or reusable workflow (across `jobs.<id>.uses`, `jobs.<id>.steps[].uses`, and `runs.steps[].uses`) not pinned to `@<40-char-lowercase-hex>` (or `docker://...@sha256:<64-hex>`) | Pin all external references to immutable commit SHAs or digests |
| `WF09_UNTRUSTED_SHELL_INTERP` | Direct `${{ github.event.issue.* \| pull_request.* \| comment.body \| head_ref }}` inside `run:` | Bind untrusted values through step `env:` variables and double-quote in Bash |
| `WF10_CONTAINER_OR_UNICODE` | `docker run` missing `--user`, `--cap-drop=ALL`, or `--security-opt=no-new-privileges` (evaluated across multiline `\` continuations), OR unsafe Unicode BiDi/control characters anywhere in the file | Pass all hardening flags on every `docker run` and strip unsafe Unicode characters |

---

## 3. Container, Path & Host Containment Controls

1. **Read-Only Non-Root Containers:** Both `ecc-ci-runner` and `ecc-llm-gateway` run as UID/GID `10001:10001` with `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, and `tmpfs /tmp:rw,noexec,nosuid,size=64m`. Plane 1 static gates additionally run with `--network=none` and `-v "$WORKSPACE:/workspace:ro"`.
2. **Git Isolation:** Write-plane containers mount `.git` read-only (`/workspace/.git:ro`) with `GIT_OPTIONAL_LOCKS=0`. Host git invocations always pass `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, mask short-lived GitHub App tokens (`::add-mask::`), authenticate via `GIT_CONFIG_COUNT=1`, and push non-force (`HEAD:refs/heads/agent/issue-<N>`).
3. **Path Boundary & Symlink Ban (`assertPathWithinRoot`):** Rejects null bytes, paths `> 4096` chars, sibling prefix collisions (e.g., `/workspace-evil` vs `/workspace`), and any symlink segment verified via `fs.lstatSync`.
4. **Config Protection & Anti-Skip (`checkConfigProtection` & `actions/config-protection-guard`):** Blocks changes to `.git/`, `.github/workflows/`, `.github/CODEOWNERS`, `.agentshield/`, `hooks/`, `.env` / `.env.*` (allowing `.env.example`), all ESLint/Prettier/Biome/Ruff/ShellCheck/Stylelint/Markdownlint/Commitlint/Oxlint config files at any directory depth, and skipped-test patterns (`it.skip(`, `test.skip(`, `describe.skip(`, `xit(`, `xtest(`, `xdescribe(`, `pytest.mark.skip`, `t.Skip(`).
5. **Host-Verified RED Proof (`actions/red-proof-gate`):** Validates `red-manifest.json` test paths against `^[A-Za-z0-9][A-Za-z0-9_./-]*$`, verifies git status touches test files only, runs `spawnSync(..., { shell: false })`, and fails closed if RED tests exit `0`.

---

## 4. OIDC Gateway & Data Protection Controls

- **Fail-Closed Startup (`loadGatewayConfig`):** Refuses to start when `GATEWAY_ALLOWED_REPOS` is missing in `oidc` mode (`MISSING_REPO_ALLOWLIST`), when OIDC/provider URLs use non-loopback `http://` (`INSECURE_OIDC_URL`/`INSECURE_PROVIDER_URL`), or when provider credentials are missing (`MISSING_PROVIDER_CREDENTIAL`).
- **`dev-loopback` Production Kill-Guard (`UNSAFE_DEV_LOOPBACK`):** Hard-exits `1` without binding a socket if `GATEWAY_AUTH_MODE=dev-loopback` is used with `GITHUB_ACTIONS=true`, `NODE_ENV=production`, a non-loopback `GATEWAY_HOST`, or `GATEWAY_DEV_TOKEN.length < 32`.
- **JWT Verification (`OidcVerifier`):** Enforces `algorithms: ["RS256"]` exclusively (`alg: none` and `HS256` rejected with `401`), validates `iss`, `aud`, mandatory `exp` and `nbf`, `clockTolerance <= 30s`, and checks `repository` (and optional `job_workflow_ref`) against allowlists (`403`).
- **HTTP Security Headers:** Every response sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`, with zero wildcard CORS headers.
- **Outbound Secret Redaction & Log Hygiene:** `redactSecrets()` scrubs GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), Anthropic (`sk-ant-`), OpenAI (`sk-`, `sk-proj-`), AWS (`AKIA`/`ASIA`), PEM private keys, `Bearer`/`Authorization`/`Cookie` headers, query secrets (`key=`, `access_token=`), and both single- and double-quoted secret JSON/JS properties before outbound provider calls and before log emission. Prompts, completions, and tokens are never logged.

---

## 5. Review Plane Fail-Closed & Supply-Chain Controls

- **Skeptic Threshold (`REFUTE_MIN_CONFIDENCE = 0.8`):** Every `CRITICAL` or `HIGH` finding requires a non-empty `proof` field (`FINDINGS_SCHEMA`) and can only be refuted when the `reasoning`-tier skeptic returns `confidence >= 0.8`. Any dimension failure, missing artifact, or skeptic outage sets `incomplete: true` and `verdict: "CHANGES_REQUESTED"`, producing an `action_required` Check Run.
- **Egress Control:** Every workflow job runs `step-security/harden-runner` (`egress-policy: block`) as its first step with explicit per-job endpoint allowlists.
- **Release Provenance & Sanitization:** `.github/workflows/release.yml` enforces SemVer tag parity across all workspace manifests, publishes npm packages with `--provenance`, builds multi-arch GHCR images signed via keyless Sigstore Cosign, attaches SPDX JSON SBOMs, and gates every commit/release on `bash scripts/sanitize-check.sh`.

---

## 6. Incident Kill-Switch & Rollback Procedures

| Incident Scenario | Immediate Containment Action |
|---|---|
| **Suspected gateway abuse or runaway spend** | Stop the `ecc-llm-gateway` service or remove the affected `owner/repo` from `GATEWAY_ALLOWED_REPOS` (fail-closed `403`/`503` halts all LLM runs while Plane 1 static CI continues normally). |
| **Compromised GitHub App key (`ECC_APP_PRIVATE_KEY`)** | Revoke the private key in GitHub App settings immediately, delete/rotate the repository secret, and audit `agent/issue-*` and `ecc-memory/*` branches. |
| **Defective or compromised OCI image release** | Revert repository variable `ECC_CI_IMAGE` to the previously Cosign-verified `@sha256:` digest. |
| **Defective reusable workflow version** | Pin caller workflows back to the prior verified 40-char release commit SHA, or disable the workflow via GitHub Actions UI. |
| **Sensitive data committed to repository** | Run `bash scripts/sanitize-check.sh` locally, rotate any exposed credentials immediately, purge affected git history if pushed, and file a private advisory per [SECURITY.md](../SECURITY.md). |
