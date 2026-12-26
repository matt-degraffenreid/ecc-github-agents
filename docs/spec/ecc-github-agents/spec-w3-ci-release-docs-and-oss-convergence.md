# SDD Specification — Wave 3: Self-Hosting CI, OSS Release Engineering & Docs Convergence (`W3-S1`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (existing root `README.md`, `LICENSE`, `NOTICE`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`; Wave `0`–`2` outputs `package.json`, `package-lock.json`, `packages/**`, `actions/**`, `templates/**`, `docker/**`, `tests/**`; net-new files in Lane `3`: `.github/workflows/ci.yml` [new], `.github/workflows/release.yml` [new], `AGENTS.md` [new], `CHANGELOG.md` [new], `docs/ADOPTION.md` [new], `docs/ARCHITECTURE.md` [new], `docs/SECURITY.md` [new], `packages/core/LICENSE` [new], `packages/core/NOTICE` [new], `packages/core/README.md` [new], `packages/gateway/LICENSE` [new], `packages/gateway/NOTICE` [new], `packages/gateway/README.md` [new], `packages/cli/LICENSE` [new], `packages/cli/NOTICE` [new], `packages/cli/README.md` [new])
- **Placement:** Wave `3` — Spec `W3-S1` of `1` (Serial Convergence & Release Gate — Lane 3)
- **Upstream Dependencies:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md), [spec-w1-oidc-llm-gateway.md](./spec-w1-oidc-llm-gateway.md), [spec-w1-ecc-ci-runtime-and-sdk.md](./spec-w1-ecc-ci-runtime-and-sdk.md), [spec-w1-reusable-workflows-actions-and-templates.md](./spec-w1-reusable-workflows-actions-and-templates.md), [spec-w2-immutable-oci-containers.md](./spec-w2-immutable-oci-containers.md), [spec-w2-real-shell-e2e-and-chaos-suite.md](./spec-w2-real-shell-e2e-and-chaos-suite.md)
- **Downstream Dependents:** None (Final Convergence Wave)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `ecc-github-agents` currently has a pre-code `README.md` stub and lacks self-hosting CI (`.github/workflows/ci.yml` [new]), tag-triggered OSS release automation (`.github/workflows/release.yml` [new]), `AGENTS.md` [new], `CHANGELOG.md` [new], and consumer adoption/architecture/security guides (`docs/ADOPTION.md` [new], `docs/ARCHITECTURE.md` [new], `docs/SECURITY.md` [new]).
- Without a dogfooding CI workflow and automated release provenance pipeline, OSS releases risk broken package exports, unpinned digests, missing SBOMs, or drifted consumer documentation.

### Why It Is a Problem
- An OSS automation framework that fails its own workflow-security, coverage, or sanitization checks undermines adopter trust immediately.
- External adopters need clear copy-ready adoption instructions covering all 4 composable surfaces (Composite Actions, Reusable Workflows, npm CLI/SDK, and signed OCI images) plus gateway deployment options (cloud providers and local GPU `openai-compatible` endpoints).

### Who Is Affected
- **External Repository Adopters:** Follow `README.md` and `docs/ADOPTION.md` [new] to import pinned actions, reusable workflows, npm packages, or OCI digests.
- **Maintainers & Automated Contributors:** Rely on `AGENTS.md` [new], `.github/workflows/ci.yml` [new], and `.github/workflows/release.yml` [new] for continuous quality enforcement and one-tag OSS publishing.

---

## 2. Scope

### In Scope
- Create self-hosting `.github/workflows/ci.yml` [new] (passing all 10 `validateWorkflowSecurity` rules with `0` violations):
  - Top-level `permissions: {}`, `harden-runner` egress block, pinned 40-char Action SHAs, `persist-credentials: false`, zero `actions/cache`, `npm ci --ignore-scripts`.
  - Jobs: `build-lint-test` (build, typecheck, lint, `c8` `>= 80%` coverage across `core`, `gateway`, `cli`, `npm audit --audit-level=high && npm audit signatures`), `static-and-workflow-gates` (`ecc-ci static-gates --repo .`, `node --test tests/workflows/*.test.mjs`, `bash scripts/sanitize-check.sh`), `real-shell-e2e` (`node --test tests/e2e/*.test.mjs`), and `docker-smoke` (`bash docker/smoke-test.sh`).
- Create tag-triggered `.github/workflows/release.yml` [new] (`on.push.tags: ["v*.*.*"]`, passing all 10 `validateWorkflowSecurity` rules):
  - Re-runs full build/test/sanitize gate before publishing.
  - Publishes `@ecc-github-agents/core`, `@ecc-github-agents/gateway`, and `@ecc-github-agents/cli` to npm with `--provenance` (`id-token: write` scoped strictly to the publish job) when `NPM_TOKEN` is configured.
  - Builds and pushes multi-arch (`linux/amd64`, `linux/arm64`) `ecc-ci-runner` and `ecc-llm-gateway` OCI images to GHCR (`packages: write` scoped strictly to the container release job), signs digests with Sigstore Cosign keyless OIDC, generates SPDX SBOMs, and creates a GitHub Release containing copy-ready pinned `@sha256:` consumer snippets.
- Finalize npm package publish metadata (`repository`, `homepage`, `bugs`, `license: "Apache-2.0"`, `files`, `exports`, `engines: { "node": ">=22.0.0" }`, `publishConfig: { "access": "public" }`) across root and workspace `package.json` files, populate package-local `LICENSE`, `NOTICE`, and concise `README.md` inside each of `packages/core/`, `packages/gateway/`, and `packages/cli/` (so Apache-2.0 legal notices are packaged cleanly under `--ignore-scripts`), and verify `npm pack --dry-run` on all 3 packages.
- Write concise, grounded OSS documentation:
  - Update `README.md` with verified quickstart commands, all 4 composable import surfaces, architecture diagram, and security highlights.
  - Create `AGENTS.md` [new] (`<= 80` lines) codifying build/test commands, security invariants, disjoint module boundaries, and atomic commit rules.
  - Create `docs/ADOPTION.md` [new] (progressive 3-tier adoption guide: Level 1 Composite Actions -> Level 2 Reusable Review Workflow -> Level 3 Full Issue-to-PR TDD + Memory Compaction + Local/Enterprise Gateway setup).
  - Create `docs/ARCHITECTURE.md` [new] (Three-Plane Isolation, 4 Human Gates, state/memory/cost schemas, upstream `affaan-m/ECC` v2.2.3 reconciliation).
  - Create `docs/SECURITY.md` [new] (threat model, 10-rule CI gate matrix, `.git:ro` + config-protection, OIDC claim rules, incident kill-switch procedures).
  - Create `CHANGELOG.md` [new] (Keep a Changelog format for `0.1.0` initial OSS release).

### Out of Scope
- Modifying `docs/spec/ecc-github-agents/**` or `docs/spec/ecc-github-agents-execution-kickoff.md` (strictly read-only during implementation waves).
- Pushing commits, creating remote GitHub repositories, or publishing live npm/GHCR tags during local implementation runs (tracked under `Pending Manual Verification`).

---

## 3. User Flows

### Flow 1 — Maintainer Validates OSS Release Readiness Locally
1. **Entry Point:** Maintainer runs the Final Release Gate commands from `parallel-execution-plan.md` plus `npm pack --dry-run` on all three workspace packages.
2. **Action:** Build, typecheck, lint, `>= 80%` coverage tests, workflow security tests (now covering `ci.yml` and `release.yml` too), real-shell E2E tests, Docker smoke test, and `scripts/sanitize-check.sh` execute sequentially.
3. **Outcome:** All gates exit `0`; `npm pack --dry-run` confirms zero stray test/secret/spec files inside published tarballs.

### Flow 2 — Maintainer Cuts Tagged OSS Release (`v0.1.0`)
1. **Entry Point:** Maintainer tags and pushes `v0.1.0` to public GitHub repository.
2. **Action:** `.github/workflows/release.yml` runs verification gate -> publishes npm packages with provenance -> builds/signs multi-arch GHCR OCI images + SPDX SBOM -> publishes GitHub Release notes with pinned digests.
3. **Outcome:** External projects can immediately import via npm, pinned GitHub Action/Workflow SHA, or signed `@sha256:` OCI digest.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **`.github/workflows/ci.yml`** | Triggered on `push: [main]` and `pull_request` | Executing `build-lint-test`, `static-and-workflow-gates`, `real-shell-e2e`, and `docker-smoke` | Fails PR check on any violation, coverage `< 80%`, sanitize leak, or E2E failure | Fork PR runs full deterministic local/mock suite with zero secrets | All required CI checks report green |
| **`.github/workflows/release.yml`** | Inactive until SemVer tag `v*.*.*` is pushed | Verifying -> publishing npm -> building/signing GHCR -> drafting Release | Fails closed before publishing if any verification, `npm pack`, or `sanitize-check.sh` gate fails | Skips npm publish cleanly with explicit notice if `NPM_TOKEN` secret is unset while still publishing GHCR + GitHub Release | Published GitHub Release with verified npm versions, signed `@sha256:` digests, and SPDX SBOMs |
| **OSS Docs & `npm pack`** | Grounded exclusively in verified implemented commands and paths | Running `npm pack --dry-run` and `sanitize-check.sh` | Fails gate if tarball includes `.env*`, `tests/`, or unbuilt `src/` secrets, omits `LICENSE`/`NOTICE`, or if docs contain broken relative links | Empty `dist/` or missing package-local `LICENSE`/`NOTICE` fails `npm pack --dry-run` precheck before tarball publication | Clean publishable tarballs and zero broken relative doc links |

---

## 5. Business Logic

1. **Dogfooding CI Parity Rule:**
   - `.github/workflows/ci.yml` and `.github/workflows/release.yml` MUST pass `@ecc-github-agents/core`'s `validateWorkflowSecurity()` with `0` violations (same 10 rules enforced on downstream consumers).
   - Every external GitHub Action in `ci.yml` and `release.yml` (including `docker/setup-qemu-action`, `docker/setup-buildx-action`, `docker/login-action`, `docker/build-push-action`, `sigstore/cosign-installer`, `anchore/sbom-action`, `softprops/action-gh-release`) MUST pin to the exact verified 40-char lowercase hex commit SHA listed in `master-plan.md` Section 1.1.
   - `ci.yml` MUST pair `npm audit` with `npm audit signatures` (`WF07`).
2. **Release Integrity & Package Allowlist Rule:**
   - Every publishable workspace `package.json` (`core`, `gateway`, `cli`) MUST declare an explicit `"files": ["dist", "LICENSE", "NOTICE", "README.md"]` allowlist AND contain matching package-local `LICENSE`, `NOTICE`, and `README.md` files (identical to root `LICENSE`/`NOTICE` so `npm pack` includes legal notices cleanly with `--ignore-scripts` and zero `prepack` hooks).
   - `IF` tag version `vX.Y.Z` does not match `package.json` version `X.Y.Z` `-> THEN` `release.yml` verification job fails closed before publishing (`VERSION_MISMATCH`).
3. **Documentation Grounding & Zero-Leak Rule:**
   - Every CLI flag, env var, action input, and file path cited in `README.md`, `AGENTS.md`, `docs/ADOPTION.md`, `docs/ARCHITECTURE.md`, and `docs/SECURITY.md` MUST match the live implemented codebase from Waves `0`–`2`.
   - Zero internal links, tracker IDs, corporate hostnames, hardcoded home paths, real non-example emails, or credentials may appear anywhere in tracked files (`scripts/sanitize-check.sh` exits `0`).

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | Release tag `v0.1.0` pushed when `packages/cli/package.json` is still `0.0.1` | `release.yml` version-parity precheck exits `1` (`VERSION_MISMATCH`) prior to npm or GHCR publishing. |
| `EC-02` | Maintainer mirrors repository to an org without npm publishing enabled (`NPM_TOKEN` unset) | `release.yml` npm publish job checks secret presence cleanly and still produces signed GHCR OCI images and GitHub Release notes without failing the GHCR track. |
| `EC-03` | `npm pack --dry-run` run after local tests left temp files in package directory | Explicit `"files"` allowlist ensures tarballs include ONLY `dist/`, `LICENSE`, `NOTICE`, and `README.md`. |
| `EC-04` | `ci.yml` runs on an external contributor fork PR | Zero secrets are referenced in `ci.yml`; all 4 jobs run purely offline with the `mock` gateway provider and local loopback `127.0.0.1` `oidc` JWKS mode (since `dev-loopback` is hard-blocked under `GITHUB_ACTIONS=true`). |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract (Release Workflow)
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `NPM_TOKEN` (secret) | npm automation token | Unset | Skips npm publish job; GHCR + Release proceed | `No` (optional) |
| `GITHUB_TOKEN` (automatic) | Job-scoped token | Provided by GitHub Actions | `packages: write` & `contents: write` scoped strictly to release jobs | `Yes` (in Actions) |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// Workspace npm Package Publish Allowlist (core, gateway, cli):
{
  "license": "Apache-2.0",
  "type": "module",
  "engines": { "node": ">=22.0.0" },
  "files": ["dist", "LICENSE", "NOTICE", "README.md"],
  "publishConfig": { "access": "public", "provenance": true }
}
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **Pull Request CI (`ci.yml`)** | Repo read + test execution | Top-level `permissions: {}`, job-level `contents: read` only; zero secrets | Fails PR status check on any test, coverage, static-gate, or sanitize violation |
| **Tag Release Workflow (`release.yml`)** | npm registry + GHCR + GitHub Releases | Top-level `permissions: {}`; `id-token: write` scoped ONLY to npm/Cosign jobs; `packages: write` scoped ONLY to OCI push job; `contents: write` scoped ONLY to GitHub Release job | Fails closed prior to publish on version mismatch or gate failure |

---

## 9. Acceptance Criteria

1. **`AC-W3-01` (Security Verification — Dogfooded Workflow & Sanitization Gates):** `node packages/cli/dist/bin/ecc-ci.js static-gates --repo .`, `node --test tests/workflows/*.test.mjs`, and `bash scripts/sanitize-check.sh` all exit `0` with `0` violations covering `.github/workflows/ci.yml` and `.github/workflows/release.yml` as well as all Wave 1 workflows/actions/templates.
2. **`AC-W3-02` (Full Workspace Test & Coverage Convergence):** `npm ci --ignore-scripts && npm run build && npm run typecheck && npm run lint && npm test` exits `0` with `>= 80%` lines, branches, functions, and statements across `@ecc-github-agents/core`, `@ecc-github-agents/gateway`, and `@ecc-github-agents/cli`.
3. **`AC-W3-03` (Publishable Tarball & E2E Proof):** `npm pack --dry-run --workspace=@ecc-github-agents/{core,gateway,cli}` succeeds cleanly on all 3 workspaces, asserting each tarball contains `dist/`, `LICENSE`, `NOTICE`, `README.md`, and `package.json` (and zero test/secret/spec files), `node --test tests/e2e/*.test.mjs` passes with `0` failures/skips (including under `GITHUB_ACTIONS=true` using local OIDC JWKS), and `bash docker/smoke-test.sh` passes (or is logged under `Pending Manual Verification` if Docker daemon is unavailable).
4. **`AC-W3-04` (Documentation Integrity & Link Verification):** `README.md`, `AGENTS.md`, `CHANGELOG.md`, `docs/ADOPTION.md`, `docs/ARCHITECTURE.md`, and `docs/SECURITY.md` exist, contain zero broken relative Markdown links, and zero `TBD`/`TODO` placeholders.

---

## 10. Validation Checklist

| # | Pre-Development Validation Gate | Status | Evidence / Anchor |
|---|---|---|---|
| 1 | Problem clearly defines today's gap, impact, and affected personas | **PASS** | Section 1 |
| 2 | Scope explicitly separates In Scope and Out of Scope | **PASS** | Section 2 |
| 3 | User Flows define entry points, actions, and concrete outcomes | **PASS** | Section 3 |
| 4 | All 5 UI / Operator States (`Default`, `Loading`, `Error`, `Empty`, `Success`) defined | **PASS** | Section 4 |
| 5 | Business Logic uses deterministic `IF -> THEN` rules or decision tables | **PASS** | Section 5 |
| 6 | Edge Cases cover invalid input, concurrency, resources, and failure/recovery | **PASS** | Section 6 |
| 7 | Data Structures specify types, defaults, wire formats, and storage keys | **PASS** | Section 7 |
| 8 | Permissions & Roles define caller auth and fail-closed rejection behavior | **PASS** | Section 8 |
| 9 | Acceptance Criteria are numbered, measurable, and empirically verified | **PASS** | Section 9 |
| 10 | Mechanical gate (`check_sdd_spec.py --strict --public-repo`) passes with `0E/0W` | **PASS** | Blind-Critic Log |

---

## Blind-Critic Validation Log

- **Initial Draft Completeness Score:** `7.7 / 10`
- **Findings Identified:**
  1. *(Contract & Wire Parity)* Initial draft assumed `real-shell-e2e` inside GitHub Actions (`GITHUB_ACTIONS=true`) could run `dev-loopback` mode, contradicting `W1-S1`'s hard ban on `dev-loopback` when `GITHUB_ACTIONS=true`.
  2. *(Security & Fail-Closed)* Initial draft did not enforce tag-to-`package.json` SemVer parity before publishing or pair `npm audit` with `npm audit signatures`.
  3. *(Toolchain & Hygiene)* Initial draft lacked `npm pack --dry-run` verification of the tarball `"files"` allowlist.
- **Refinements Applied:** Specified local-JWKS `oidc` E2E execution under `GITHUB_ACTIONS=true` (Sections 6 `EC-04`, 9 `AC-W3-03`), added SemVer tag parity check + `npm audit signatures` in `ci.yml` (Sections 2, 5, 6), and mandated `npm pack --dry-run` validation across all 3 packages (Sections 2, 9).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.6 / 10`
- **Gate Verdict:** **`GO`**
