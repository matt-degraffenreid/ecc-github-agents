# Parallelism & Disjoint-Slice Execution Plan — `ecc-github-agents`

- **Master Plan:** [master-plan.md](./master-plan.md)
- **Specs Covered:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md), [spec-w1-oidc-llm-gateway.md](./spec-w1-oidc-llm-gateway.md), [spec-w1-ecc-ci-runtime-and-sdk.md](./spec-w1-ecc-ci-runtime-and-sdk.md), [spec-w1-reusable-workflows-actions-and-templates.md](./spec-w1-reusable-workflows-actions-and-templates.md), [spec-w2-immutable-oci-containers.md](./spec-w2-immutable-oci-containers.md), [spec-w2-real-shell-e2e-and-chaos-suite.md](./spec-w2-real-shell-e2e-and-chaos-suite.md), [spec-w3-ci-release-docs-and-oss-convergence.md](./spec-w3-ci-release-docs-and-oss-convergence.md)

---

## 1. Execution Dependency DAG

```mermaid
flowchart LR
  P0["Phase 0 (Serial)<br/>Lane 0: W0-S1<br/>Workspace + Core + Sanitizer"] --> B01{"Sync Gate 0 -> 1"}
  B01 --> P1A["Phase 1 — Lane 1A: W1-S1<br/>packages/gateway/**"]
  B01 --> P1B["Phase 1 — Lane 1B: W1-S2<br/>packages/cli/**"]
  B01 --> P1C["Phase 1 — Lane 1C: W1-S3<br/>reusable-agent-*.yml, actions/**,<br/>templates/**, tests/workflows/**"]
  P1A --> B12{"Sync Gate 1 -> 2"}
  P1B --> B12
  P1C --> B12
  B12 --> P2A["Phase 2 — Lane 2A: W2-S1<br/>docker/** + .dockerignore"]
  B12 --> P2B["Phase 2 — Lane 2B: W2-S2<br/>tests/e2e/**"]
  P2A --> B23{"Sync Gate 2 -> 3"}
  P2B --> B23
  B23 --> P3["Phase 3 (Serial)<br/>Lane 3: W3-S1<br/>ci.yml, release.yml, Docs, Convergence"]
```

---

## 2. Phase-by-Phase Disjoint Lane Matrix

### Phase 0 — Serial Foundation
| Lane | Spec(s) | Exclusive Write Paths | Hard Prerequisites |
|---|---|---|---|
| **Lane 0** | `W0-S1` | `package.json`, `package-lock.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.npmrc`, `packages/core/**`, `packages/gateway/package.json`, `packages/gateway/tsconfig.json`, `packages/gateway/src/index.ts`, `packages/cli/package.json`, `packages/cli/tsconfig.json`, `packages/cli/src/index.ts`, `scripts/sanitize-check.sh`, `fixtures/**` | None |

### Phase 1 — Concurrent Fan-Out (`3` Parallel Lanes)
| Lane | Spec(s) | Exclusive Write Paths | Hard Prerequisites |
|---|---|---|---|
| **Lane 1A** | `W1-S1` | `packages/gateway/src/**`, `packages/gateway/test/**` | Sync Gate `0 -> 1` |
| **Lane 1B** | `W1-S2` | `packages/cli/src/**`, `packages/cli/test/**` | Sync Gate `0 -> 1` |
| **Lane 1C** | `W1-S3` | `.github/workflows/reusable-agent-plan.yml`, `.github/workflows/reusable-agent-tdd.yml`, `.github/workflows/reusable-agent-review.yml`, `.github/workflows/reusable-agent-memory.yml`, `actions/**`, `templates/**`, `tests/workflows/**` | Sync Gate `0 -> 1` |

### Phase 2 — Concurrent Packaging & Verification (`2` Parallel Lanes)
| Lane | Spec(s) | Exclusive Write Paths | Hard Prerequisites |
|---|---|---|---|
| **Lane 2A** | `W2-S1` | `docker/**`, `.dockerignore` | Sync Gate `1 -> 2` |
| **Lane 2B** | `W2-S2` | `tests/e2e/**` | Sync Gate `1 -> 2` |

### Phase 3 — Serial Convergence & OSS Release
| Lane | Spec(s) | Exclusive Write Paths | Hard Prerequisites |
|---|---|---|---|
| **Lane 3** | `W3-S1` | `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `AGENTS.md`, `CHANGELOG.md`, `README.md`, `docs/ADOPTION.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `package.json`, `package-lock.json`, `packages/core/package.json`, `packages/gateway/package.json`, `packages/cli/package.json`, `packages/core/LICENSE`, `packages/core/NOTICE`, `packages/core/README.md`, `packages/gateway/LICENSE`, `packages/gateway/NOTICE`, `packages/gateway/README.md`, `packages/cli/LICENSE`, `packages/cli/NOTICE`, `packages/cli/README.md` | Sync Gate `2 -> 3` |

---

## 3. Shared Hot-File Serialization Rules

| # | Shared Hotspot File(s) | Exclusive Owner / Serialization Rule |
|---|---|---|
| **1** | `package.json`, `package-lock.json`, `packages/{core,gateway,cli}/package.json`, `tsconfig.base.json`, `packages/{core,gateway,cli}/tsconfig.json`, `eslint.config.mjs`, `.npmrc` | Created and workspace-wired once in **Phase 0 (Lane 0)** declaring `"workspaces": ["packages/*"]`, all three workspace `package.json`/`tsconfig.json` files (plus minimal `export {};` stubs in `packages/{gateway,cli}/src/index.ts`), and all pure-JS dependencies (`zod`, `js-yaml`, `jose`, `typescript`, `eslint`, `@eslint/js`, `typescript-eslint`, `c8`, `@types/node`, `@types/js-yaml`) upfront so `npm ci --ignore-scripts` and `npm run build` succeed cleanly and **Phase 1** / **Phase 2** concurrent lanes NEVER mutate workspace manifests or `package-lock.json`. Final npm publish metadata refinements land serially in **Phase 3 (Lane 3)** followed by an isolated lockfile commit if regenerated. |
| **2** | `packages/core/src/index.ts`, `packages/core/src/schemas/**` | Locked in **Phase 0 (Lane 0)** before Sync Gate `0 -> 1`; strictly read-only across **Phase 1** (`Lane 1A`, `Lane 1B`, `Lane 1C`) and **Phase 2** (`Lane 2A`, `Lane 2B`). Any discovered schema gap pauses fan-out and lands as an explicit serial patch before resuming. |
| **3** | `.github/workflows/**` | Partitioned strictly by filename and phase: `reusable-agent-{plan,tdd,review,memory}.yml` belong exclusively to **Phase 1 (Lane 1C)**; `ci.yml` and `release.yml` belong exclusively to **Phase 3 (Lane 3)**. No two concurrent lanes ever touch the same workflow file. |
| **4** | `README.md`, `AGENTS.md`, `docs/ADOPTION.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md` | Frozen across **Phases 0–2**; updated serially in **Phase 3 (Lane 3)** after all CLI commands, actions, workflows, and container builds are empirically verified. |
| **5** | `docs/spec/ecc-github-agents/**`, `docs/spec/ecc-github-agents-execution-kickoff.md` | Strictly read-only throughout all implementation waves (`Phases 0–3`). |

---

## 4. Phase Sync Barriers (Merge-Blocking Gates)

All gate commands are grounded in the verified local toolchain (`node v22.23.1`, `npm 10.9.8`, `docker 29.9.1`, `bash`, `git`):

- **Sync Gate `0 -> 1` (After Lane 0):**
  1. `npm ci --ignore-scripts` exits `0` with zero native build warnings.
  2. `npm run build && npm run typecheck && npm run lint` exits `0`.
  3. `npm --workspace=@ecc-github-agents/core test` passes with `>= 80%` lines, branches, functions, and statements via `c8`.
  4. `bash scripts/sanitize-check.sh` exits `0`.
  5. `git status --porcelain` confirms clean committed state (excluding any pre-existing untracked kickoff brief named in kickoff baseline).

- **Sync Gate `1 -> 2` (After Lanes 1A, 1B, 1C Converge):**
  1. `npm run build && npm run typecheck && npm run lint` exits `0` across `core`, `gateway`, and `cli`.
  2. `npm --workspace=@ecc-github-agents/core test && npm --workspace=@ecc-github-agents/gateway test && npm --workspace=@ecc-github-agents/cli test` all pass with `>= 80%` lines, branches, functions, and statements.
  3. `node --test tests/workflows/*.test.mjs` passes (YAML syntax, JS `node --check`, `bash -n`, pinned 40-char Action SHAs, and `@ecc-github-agents/core` 10-rule workflow validator returning `0` violations across all `4` reusable workflows, `3` composite actions, and `4` caller templates).
  4. `node packages/cli/dist/bin/ecc-ci.js static-gates --repo .` exits `0`.
  5. `bash scripts/sanitize-check.sh` exits `0`.

- **Sync Gate `2 -> 3` (After Lanes 2A, 2B Converge):**
  1. `docker build -f docker/Dockerfile.ecc-ci -t ecc-ci-runner:local .` and `docker build -f docker/Dockerfile.ecc-gateway -t ecc-llm-gateway:local .` succeed (or, on hosts without a live Docker daemon, Dockerfile lint + build-context checks pass and live Docker daemon smoke tests are logged under `Pending Manual Verification`).
  2. Read-only non-root container smoke test: `docker run --rm --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --tmpfs /tmp:rw,noexec,nosuid,size=64m -v "$PWD:/workspace:ro" ecc-ci-runner:local static-gates --repo /workspace` exits `0` and verifies `id -u` is non-zero (`65532` or `10001`).
  3. `node --test tests/e2e/*.test.mjs` passes 100% real-shell compiled CLI `<->` loopback gateway (`127.0.0.1`) and chaos tests with zero skipped tests.

- **Final Release Gate (After Lane 3 Convergence):**
  1. `npm ci --ignore-scripts && npm run build && npm run typecheck && npm run lint && npm test` exits `0` with `>= 80%` lines, branches, functions, and statements across all workspaces.
  2. `node packages/cli/dist/bin/ecc-ci.js static-gates --repo .` exits `0` across ALL workflows including `ci.yml` and `release.yml`.
  3. `node --test tests/workflows/*.test.mjs && node --test tests/e2e/*.test.mjs` exits `0`.
  4. `bash scripts/sanitize-check.sh` exits `0` with zero secret, internal link, corporate host, home path, or non-example email findings.
  5. Independent final verification pass checks every `AC-*` across `W0-S1`..`W3-S1`, verifies zero temporary worktrees or scratch files remain, and confirms clean git status (preserving only any explicitly protected pre-existing untracked file).
