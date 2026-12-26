# SDD Specification — Wave 2: Immutable Non-Root OCI Containers & Local Compose (`W2-S1`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (consumes built `packages/core`, `packages/gateway`, `packages/cli` from Waves `0`–`1`; net-new files in Lane `2A`: `docker/Dockerfile.ecc-ci` [new], `docker/Dockerfile.ecc-gateway` [new], `docker/docker-compose.local.yml` [new], `docker/smoke-test.sh` [new], `.dockerignore` [new])
- **Placement:** Wave `2` — Spec `W2-S1` of `2` (Concurrent Lane `2A` — parallel with `W2-S2`)
- **Upstream Dependencies:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md), [spec-w1-oidc-llm-gateway.md](./spec-w1-oidc-llm-gateway.md), [spec-w1-ecc-ci-runtime-and-sdk.md](./spec-w1-ecc-ci-runtime-and-sdk.md)
- **Downstream Dependents:** [spec-w3-ci-release-docs-and-oss-convergence.md](./spec-w3-ci-release-docs-and-oss-convergence.md)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `ecc-github-agents` currently lacks Dockerfiles, a root `.dockerignore`, a local loopback `docker-compose.local.yml`, and automated container smoke tests (`docker/Dockerfile.ecc-ci` [new], `docker/Dockerfile.ecc-gateway` [new], `.dockerignore` [new]).
- Workflows in `W1-S3` require an immutable non-root `ecc-ci-runner` container image that runs under `--read-only --cap-drop=ALL --security-opt=no-new-privileges:true --user <uid>:<gid>` and bundles pinned `ecc-universal@2.2.3` agents/skills/rules/hooks via `ECC_ASSETS_DIR`.

### Why It Is a Problem
- Running CI tools directly on the GitHub Actions host or inside root-owned mutable images breaks container isolation and allows PR artifacts to tamper with `scripts/ci/*` or `.git/hooks/*`.
- Shipping a bloated image without `.dockerignore` leaks `.git/`, `.env`, or scratch files into build layers and slows CI cold starts.

### Who Is Affected
- **Enterprise CI Operators:** Pull digest-pinned `ecc-ci-runner@sha256:...` and `ecc-llm-gateway@sha256:...` into self-hosted or GitHub-hosted runners.
- **Local Developers:** Spin up the gateway + CLI locally against loopback or local GPU servers via `docker/docker-compose.local.yml` [new].

---

## 2. Scope

### In Scope
- Create root `.dockerignore` [new] excluding `.git`, `node_modules`, `dist`, `coverage`, `.env*`, `*.pem`, `*.key`, `.ecc-ledger`, `tmp`, and `docs/spec`.
- Create multi-stage `docker/Dockerfile.ecc-ci` [new]:
  - Builder stage: `node:22-bookworm-slim` (version-pinned base, OCI labels `org.opencontainers.image.*`), runs `npm ci --ignore-scripts` and `npm run build` for `@ecc-github-agents/core` and `@ecc-github-agents/cli`.
  - Assets stage: installs pinned `ecc-universal@2.2.3` with `--ignore-scripts` into `/opt/ecc-assets` (retaining `agents/`, `skills/`, `rules/`, `hooks/`, `manifests/`, `schemas/`).
  - Runtime stage: minimal `node:22-bookworm-slim` with `git` (no curl/wget/build-essential), dedicated non-root user `ecc` (`UID 10001`, `GID 10001`), `ENV ECC_ASSETS_DIR=/opt/ecc-assets`, `ENV NODE_ENV=production`, `USER 10001:10001`, `ENTRYPOINT ["node", "/app/packages/cli/dist/bin/ecc-ci.js"]`.
- Create multi-stage `docker/Dockerfile.ecc-gateway` [new]:
  - Builder stage compiles `@ecc-github-agents/core` and `@ecc-github-agents/gateway` using `npm ci --ignore-scripts`.
  - Runtime stage sets `ENV NODE_ENV=production`, `ENV GATEWAY_HOST=0.0.0.0`, `ENV HOME=/tmp`, runs as `USER 10001:10001`, `EXPOSE 8787`, `HEALTHCHECK` calling loopback `http://127.0.0.1:8787/healthz` via Node `fetch` (zero `curl` dependency), `ENTRYPOINT ["node", "/app/packages/gateway/dist/index.js"]`, writable ledger mount point `/var/lib/ecc-ledger` (`0700` owned by `10001:10001`).
- Create `docker/docker-compose.local.yml` [new] publishing strictly to host `127.0.0.1:8787:8787` (container listens on `0.0.0.0:8787` in production `GATEWAY_AUTH_MODE=oidc` mode with `GATEWAY_ALLOWED_REPOS=${GATEWAY_ALLOWED_REPOS:?set owner/repo}` and `GATEWAY_PROVIDER=mock` default — preserving `W1-S1`'s zero-compromise `dev-loopback` ban on `0.0.0.0`/`NODE_ENV=production`), `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `tmpfs: [/tmp:rw,noexec,nosuid,size=64m]`, and named volume at `/var/lib/ecc-ledger`.
- Create `docker/smoke-test.sh` [new] executing deterministic non-root `:ro` container verification for both images (launching `ecc-llm-gateway:local` with `-p 127.0.0.1:<ephemeral>:8787`, `GATEWAY_HOST=0.0.0.0`, `GATEWAY_AUTH_MODE=oidc`, `GATEWAY_ALLOWED_REPOS=example/smoke`, `GATEWAY_PROVIDER=mock`, `--read-only`, and `--tmpfs /var/lib/ecc-ledger:rw,noexec,nosuid,size=16m,uid=10001,gid=10001`).

### Out of Scope
- Pushing images to GHCR or running Sigstore Cosign signing (handled in tag-triggered `.github/workflows/release.yml` in `W3-S1`).
- Kubernetes Helm charts or Terraform cloud deployments (consumers deploy `ecc-llm-gateway` OCI image onto their own orchestrator).

---

## 3. User Flows

### Flow 1 — Build & Verify Non-Root `ecc-ci` Image Under `:ro` Constraints
1. **Entry Point:** Operator or CI runs `bash docker/smoke-test.sh`.
2. **Action:** Builds `ecc-ci-runner:local` and `ecc-llm-gateway:local`, runs `ecc-ci-runner:local static-gates --repo /workspace` with `--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --tmpfs /tmp:rw,noexec,nosuid,size=64m -v "$PWD:/workspace:ro"`, and verifies `id -u` equals `10001` and `/opt/ecc-assets/agents` contains ECC assets.
3. **Outcome:** Exits `0` proving both images function identically under production read-only, dropped-capability constraints.

### Flow 2 — Local Gateway Stack Startup
1. **Entry Point:** Developer runs `docker compose -f docker/docker-compose.local.yml up -d`.
2. **Action:** Compose launches `ecc-llm-gateway` bound strictly to `127.0.0.1:8787` with read-only rootfs and isolated `/var/lib/ecc-ledger` volume.
3. **Outcome:** `GET http://127.0.0.1:8787/healthz` returns `200 OK`; container is unreachable on external LAN interfaces.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **`docker build` (`ecc-ci`, `ecc-gateway`)** | Multi-stage Dockerfile pinned to `node:22-bookworm-slim` | Executing `npm ci --ignore-scripts` and TypeScript compilation | Non-zero exit on lockfile mismatch, missing build artifact, or missing `ecc-universal@2.2.3` asset directory | Empty build context or empty `dist/` directory fails builder stage immediately before assembling runtime layer | Produces non-root image (`UID 10001`) with OCI labels |
| **`ecc-ci-runner` Container Runtime** | `USER 10001:10001`, `--read-only`, `ECC_ASSETS_DIR=/opt/ecc-assets` | Running `ecc-ci <subcommand>` against mounted `/workspace` | Exits `1` / `2` with structured JSON error on stderr; fails closed if write attempted on `:ro` rootfs | Running with zero args prints usage to stderr and exits `2` | Completes subcommand cleanly under `--read-only --cap-drop=ALL` |
| **`ecc-llm-gateway` Container Runtime** | Listening on configured host/port with `/var/lib/ecc-ledger` | Serving `/healthz`, `/readyz`, `/v1/complete` | `HEALTHCHECK` transitions to `unhealthy` if `/healthz` fails 3 consecutive probes; startup exits `1` on missing OIDC allowlist | Fresh ledger volume initializes empty `usage.jsonl` (`0o600`) | `HEALTHCHECK` reports `healthy`; graceful `SIGTERM` drains in `<= 10s` |
| **`docker/smoke-test.sh`** | Executable Bash script (`set -euo pipefail`) | Building images and probing `:ro` execution + `/healthz` | Fails immediately on root UID (`0`), writable rootfs assumption, or non-200 health probe, always cleaning up temp containers via `trap EXIT` | Skips live daemon build with explicit `DOCKER_DAEMON_UNAVAILABLE` warning only when invoked with `--dry-run` | Prints `DOCKER_SMOKE_PASS` and exits `0` |

---

## 5. Business Logic

1. **Zero-Root & Read-Only Filesystem Invariant:**
   - Both Dockerfiles MUST create UID/GID `10001` (`ecc`) and end with `USER 10001:10001`.
   - `IF` any runtime code writes temporary files `-> THEN` writes MUST target `os.tmpdir()` (`/tmp`) or explicitly mounted output paths (`/work`, `/out`, `/var/lib/ecc-ledger`) and NEVER write into `/app` or `/opt/ecc-assets`.
2. **Lifecycle-Script-Disabled Container Builds:**
   - Every `npm ci` and `npm install` inside both Dockerfiles MUST pass `--ignore-scripts`.
   - `IF` `ecc-universal@2.2.3` installation omits `agents/` or `rules/` `-> THEN` build step `test -d /opt/ecc-assets/agents && test -d /opt/ecc-assets/rules` fails the build immediately.
3. **Minimal Attack Surface & `.dockerignore` Hygiene:**
   - Runtime stages MUST NOT install `curl`, `wget`, `sudo`, `python3`, `gcc`, or `make`; `Dockerfile.ecc-gateway` MUST NOT install `git`.
   - `.dockerignore` MUST exclude `.git`, `.env*`, `*.pem`, `*.key`, `node_modules`, and `coverage` so secrets or VCS metadata never enter Docker build contexts.
4. **Loopback Compose Security:**
   - `docker/docker-compose.local.yml` MUST publish ports strictly to host `127.0.0.1:8787:8787` (never `8787:8787` wildcard `0.0.0.0`), run `GATEWAY_AUTH_MODE=oidc` with `${GATEWAY_ALLOWED_REPOS:?set owner/repo}` (zero hardcoded tokens and zero weakening of `W1-S1`'s `dev-loopback` ban on `0.0.0.0`/`NODE_ENV=production`), mount a writable volume at `/var/lib/ecc-ledger`, and enforce `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`. Host-native `dev-loopback` development runs directly via `node packages/gateway/dist/index.js` on `127.0.0.1:8787`.

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | Host invokes `ecc-ci-runner` with arbitrary host UID (`--user "$(id -u):$(id -g)"` differing from `10001`) | `/app` and `/opt/ecc-assets` have `0555`/`0444` world-readable permissions so any unprivileged UID executes `ecc-ci` cleanly without writing to `$HOME` (`HOME=/tmp`). |
| `EC-02` | Container runs with `--read-only` and `--tmpfs /tmp:rw,noexec,nosuid,size=64m` | Zero native binaries or executable scripts are created in `/tmp`; Node runs strictly from `/app` and writes only data JSON/logs to `/tmp` or mounted `/work`. |
| `EC-03` | `docker/smoke-test.sh` fails mid-run while test gateway container is running | `trap cleanup EXIT` unconditionally executes `docker rm -f` on the ephemeral container so zero orphaned containers remain. |
| `EC-04` | Execution environment lacks outbound npm access during offline container build | Documented offline fallback: local `docker build` uses cached npm / registry when reachable; if air-gapped registry access is absent, Dockerfile static validation runs offline and live image build is reported under `Pending Manual Verification`. |
| `EC-05` | Gateway container receives `SIGTERM` from orchestrator | Node `dist/index.js` is PID `1` directly via exec-form `ENTRYPOINT [...]` (no shell wrapper swallowing signals), triggering clean HTTP drain and ledger flush. |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract (Container Runtime Defaults)
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `ECC_ASSETS_DIR` (`ecc-ci`) | Container path | `/opt/ecc-assets` | Falls back to built-in core assets | `No` |
| `HOME` (`ecc-ci`, `ecc-gateway`) | Writable tmpfs dir | `/tmp` | Prevents `EACCES` on non-existent UID home dirs | `No` |
| `GATEWAY_HOST` (`ecc-gateway`) | Bind address | `0.0.0.0` in container (`Dockerfile.ecc-gateway`); `127.0.0.1` in Node default (`W1-S1`) | Fails startup | `No` |
| `GATEWAY_LEDGER_PATH` (`ecc-gateway`) | File path | `/var/lib/ecc-ledger/usage.jsonl` | Fails startup | `No` |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// OCI Standard Labels embedded in both Dockerfiles:
// org.opencontainers.image.source="https://github.com/<owner>/ecc-github-agents"
// org.opencontainers.image.licenses="Apache-2.0"
// org.opencontainers.image.title="ecc-ci-runner" | "ecc-llm-gateway"
// org.opencontainers.image.description="Immutable non-root ECC GitHub Agents runtime"
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **Container Process (`UID 10001` or `--user uid:gid`)** | `/app/**`, `/opt/ecc-assets/**` | Read/execute only (`0555`/`0444`); zero write permission on rootfs (`--read-only`) | Kernel `EROFS` / `EACCES` blocks any runtime tampering |
| **Write-Plane Runner (`ecc-ci`)** | `/workspace/.git` | Mounted strictly `:ro` by workflow; `GIT_OPTIONAL_LOCKS=0` | Kernel `EROFS` blocks `.git/hooks/*` and `.git/config` writes |
| **Local Compose Caller** | `127.0.0.1:8787` | Loopback-only host port publication + required `${GATEWAY_ALLOWED_REPOS:?}` in `oidc` mode | Compose fails closed if `GATEWAY_ALLOWED_REPOS` is unset; unauthenticated `/v1/complete` returns `401` |

---

## 9. Acceptance Criteria

1. **`AC-W2A-01` (Security Verification — Dockerfile & Compose Hardening):** Static checks verify both Dockerfiles use multi-stage builds, `npm ci --ignore-scripts`, `USER 10001:10001`, exec-form `ENTRYPOINT`, zero `curl`/`wget`/`sudo`, zero hardcoded tokens in `docker/docker-compose.local.yml`, and strict `127.0.0.1:8787:8787` port binding.
2. **`AC-W2A-02` (Live Non-Root `:ro` Container Smoke Proof):** `bash docker/smoke-test.sh` builds `ecc-ci-runner:local` and `ecc-llm-gateway:local`, confirms `UID=10001`, executes `ecc-ci static-gates --repo /workspace` under `--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --tmpfs /tmp:rw,noexec,nosuid,size=64m -v "$PWD:/workspace:ro"` with exit `0`, verifies `/opt/ecc-assets/agents` presence, and proves `ecc-llm-gateway:local` (in `oidc` mode with writable `/var/lib/ecc-ledger` tmpfs) serves `200` on loopback `/healthz` and `/readyz` plus `401` on unauthenticated `POST /v1/complete` under `--read-only`.
3. **`AC-W2A-03` (Arbitrary Host UID Compatibility):** Running `ecc-ci-runner:local` with `--user "$(id -u):$(id -g)" --read-only` exits `0` without `EACCES` errors.
4. **`AC-W2A-04` (Build Context Hygiene):** `.dockerignore` excludes `.git`, `.env*`, `*.pem`, `*.key`, and `node_modules`; `bash -n docker/smoke-test.sh` exits `0`.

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

- **Initial Draft Completeness Score:** `7.5 / 10`
- **Findings Identified:**
  1. *(Security & Fail-Closed)* Initial draft used `curl` inside `HEALTHCHECK` and hardcoded a sample token inside `docker-compose.local.yml`.
  2. *(Lifecycle & Resources)* Initial draft assumed UID `10001` owned `$HOME`, which breaks when GitHub Actions passes `--user "$(id -u):$(id -g)"` with a host UID absent from `/etc/passwd`.
  3. *(Toolchain & Hygiene)* Initial draft did not verify `ecc-universal@2.2.3` asset directories during build or include a `trap EXIT` cleanup in `smoke-test.sh`.
- **Refinements Applied:** Replaced `curl` with native Node `fetch` `HEALTHCHECK` and `${GATEWAY_DEV_TOKEN:?}` in compose (Sections 2, 5), added `HOME=/tmp` + world-readable `0555`/`0444` `/app` and `/opt/ecc-assets` + `AC-W2A-03` arbitrary-UID test (Sections 6, 7.1, 9), and added build-time asset checks + `trap EXIT` cleanup (Sections 5, 6).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.5 / 10`
- **Gate Verdict:** **`GO`**
