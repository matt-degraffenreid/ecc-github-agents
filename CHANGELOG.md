# Changelog

All notable changes to `ecc-github-agents` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-26

Initial open-source release of `ecc-github-agents` under Apache-2.0 with third-party attribution to `affaan-m/ECC` (`v2.2.3`, MIT License).

### Added

- **Core Library (`@ecc-github-agents/core`):**
  - Canonical Zod v4 schemas: `ecc.pipeline.state.v1` (`PipelineStateSchema`), `ecc.memory.v1` (`MemoryEntrySchema`), `ecc.state-store.v1` (`StateStoreLedgerRowSchema`), `FINDINGS_SCHEMA`, `VERDICT_SCHEMA`, `GatewayRequestSchema`, `GatewayResponseSchema`, `TelemetryReceiptSchema`, `RedManifestSchema`, `PlanOutputSchema`, `TelemetrySummarySchema`, `IssueInputSchema`, and `ReviewContextSchema`.
  - Deterministic 10-rule GitHub Actions security validator (`validateWorkflowSecurity`: `WF01`–`WF10` plus `WF00` size/JSON-schema/alias-bomb fail-closed guards).
  - Trojan Source Unicode BiDi/control-character scanner (`scanUnicodeSafety`), symlink-aware path boundary containment (`assertPathWithinRoot`), host-side config-protection and anti-skip-test guard (`checkConfigProtection`), dual-quote secret redactor (`redactSecrets`), and structured JSON logger (`createLogger`).
  - Diff right-line indexer (`indexDiffRightLines`), 20-extension language/security/DB review dimension selector (`selectReviewDimensions`), `file::evidence` deduplication, and fail-closed skeptic synthesis (`REFUTE_MIN_CONFIDENCE = 0.8`).
  - BM25 `lean@1` skill router (`ROUTING_POLICY_VERSION = 13`) and deterministic project stack detector (`detectProjectStacks`).
  - Zero-dependency OSS public-repository sanitizer (`scripts/sanitize-check.sh`).
- **OIDC LLM Gateway (`@ecc-github-agents/gateway`):**
  - Fail-closed HTTP gateway (`GET /healthz`, `GET /readyz`, `GET /v1/ledger/summary`, `POST /v1/complete`) enforcing `RS256` GitHub OIDC JWT verification (`iss`, `aud`, `exp`, `nbf`, `repository`, and optional `job_workflow_ref` allowlists) with strict `dev-loopback` production/CI kill-guard.
  - Pluggable provider adapters for `anthropic`, `openai-compatible`, `vertex-anthropic`, `bedrock-anthropic`, and deterministic `mock` testing, with Anthropic prompt-cache marking and narrow retry policy.
  - Synchronous per-step/PR/daily USD budget reservation (`402`), sliding-window RPM throttling (`429`), `512 KB` body limit (`413`), outbound secret redaction, strict HTTP security headers, and rotating `0o600` JSONL usage ledger (`JsonlLedgerStore`).
- **CLI Runtime & ESM SDK (`@ecc-github-agents/cli`):**
  - `ecc-ci` CLI with 9 subcommands (`static-gates`, `plan`, `tdd-red`, `tdd-green`, `build-fix`, `review-dimension`, `verify-findings`, `memory-compact`, `init`) plus programmatic ESM SDK exports (`GatewayClient`, `EccAssetLoader`, `ContextGate`).
  - Consumer workflow scaffolder (`ecc-ci init`) supporting `minimal`, `review-only`, and `full` presets with embedded SHA-pinned templates that pass `ecc-ci static-gates`.
- **Reusable Workflows, Composite Actions & Caller Templates:**
  - Four SHA-pinned `workflow_call` workflows (`.github/workflows/reusable-agent-{plan,tdd,review,memory}.yml`) enforcing Three-Plane Isolation, 4 non-bypassable Human Gates, `.git:ro` mounts, fork isolation, and fail-closed `action_required` Check Runs.
  - Three standalone composite actions (`actions/static-gates`, `actions/config-protection-guard`, `actions/red-proof-gate`) with Node 22 stdlib-only scripts.
  - Four thin caller templates (`templates/workflows/agent-{plan,tdd-implement,review-pr,memory-compact}.yml`) and automated YAML/shell/JS/behavioral test suite (`tests/workflows/`).
- **Immutable Non-Root OCI Containers & Real-Shell E2E Suite:**
  - Multi-stage non-root (`10001:10001`) read-only Dockerfiles (`docker/Dockerfile.ecc-ci` bundling `ecc-universal@2.2.3` at `/opt/ecc-assets` and `docker/Dockerfile.ecc-gateway`), loopback `docker/docker-compose.local.yml`, and automated smoke test (`docker/smoke-test.sh`).
  - Real-shell compiled CLI `<->` loopback local-JWKS OIDC gateway E2E and adversarial chaos test suite (`tests/e2e/`).
- **CI, Release Engineering & Documentation:**
  - Self-hosting `.github/workflows/ci.yml` and tag-triggered `.github/workflows/release.yml` (SemVer parity check, npm `--provenance` publish, multi-arch GHCR OCI builds, keyless Cosign signing, SPDX SBOMs, and GitHub Release notes).
  - Package-local `LICENSE`, `NOTICE`, and `README.md` across all three workspaces, plus `AGENTS.md`, `docs/ADOPTION.md`, `docs/ARCHITECTURE.md`, and `docs/SECURITY.md`.

[0.1.0]: https://github.com/ecc-github-agents/ecc-github-agents/releases/tag/v0.1.0
