# AGENTS.md — `ecc-github-agents`

Deterministic instructions for maintainers and coding agents working in this repository.

## Build, Lint, Test & Verification Commands

All commands run from the repository root under Node `>= 22.0.0` with lifecycle scripts disabled:

```bash
npm ci --ignore-scripts
npm run build
npm run typecheck
npm run lint
npm test
npm run test:workflows
npm run test:e2e
node packages/cli/dist/bin/ecc-ci.js static-gates --repo .
npm run sanitize
npm run pack:check
bash docker/smoke-test.sh
```

- Coverage gate: `c8` enforces `>= 80%` lines, branches, functions, and statements on `@ecc-github-agents/{core,gateway,cli}`.
- E2E under CI simulation: `GITHUB_ACTIONS=true npm run test:e2e` (uses local loopback `127.0.0.1` `RS256` JWKS; `dev-loopback` is intentionally blocked).

## Module Boundaries

- `packages/core`: Shared Zod v4 schemas, 10-rule workflow validator (`WF01`–`WF10`), Unicode BiDi guard, path/config-protection guards, dual-quote redactor, BM25 `lean@1` router, stack detector, and structured JSON logger. Pure TypeScript; zero network I/O.
- `packages/gateway`: OIDC `RS256` HTTP gateway, pluggable provider adapters (`anthropic`, `openai-compatible`, `vertex-anthropic`, `bedrock-anthropic`, `mock`), synchronous USD budget enforcer, and `0o600` JSONL ledger.
- `packages/cli`: `ecc-ci` binary (`9` subcommands) and ESM SDK; `ecc-ci init` embeds its own templates in `dist/` (never reads repo-root `templates/` at runtime).
- `.github/workflows/reusable-agent-*.yml`, `actions/**`, `templates/**`: SHA-pinned reusable workflows, standalone Node 22 stdlib-only composite actions, and thin caller templates (`<= 45` lines).
- `docker/`: Multi-stage non-root (`10001:10001`) `:ro` OCI images (`ecc-ci-runner` with `ecc-universal@2.2.3`, `ecc-llm-gateway`) and loopback compose stack.
- `docs/spec/ecc-github-agents/`: Signed-off SDD specifications; update specs before changing contracts.

## Non-Negotiable Security Invariants

1. **Pure-JS Dependencies Only:** Never add native `node-gyp` dependencies; `npm ci --ignore-scripts` and `npm audit --audit-level=high && npm audit signatures` must pass.
2. **Workflow Hardening:** Every workflow declares top-level `permissions: {}`, `step-security/harden-runner` with `egress-policy: block`, 40-char pinned Action SHAs, `persist-credentials: false`, zero `pull_request_target`, zero `actions/cache`, and zero raw `${{ ... }}` expressions inside `run:` or `github-script` bodies.
3. **Zero-Key CI Runners:** Never pass raw LLM provider keys to GitHub Actions runners; authenticate via short-lived GitHub OIDC JWTs (`RS256`, `aud: ecc-llm-gateway`).
4. **Anti-Green-Fake & Containment:** Never weaken linter/formatter configs, never commit skipped tests (`it.skip`, `test.skip`, etc.), never mount `.git` writable inside write-plane containers, never grant `Bash`/`Write`/`Edit` to reviewers, and never submit `"APPROVE"` from automation.
5. **Loopback & OSS Hygiene:** Local/test servers bind strictly to `127.0.0.1`. `bash scripts/sanitize-check.sh` must exit `0` with zero secrets, corporate hostnames, hardcoded home paths, or non-example emails.

## Commit & Release Standards

- Use atomic Conventional Commits v1.0.0 (`feat`, `fix`, `refactor`, `docs`, `test`, `ci`, `build`, `chore`), `< 600` LOC per commit, subject `<= 72` chars, and separate lockfile updates from source edits.
- Keep `LICENSE`, `NOTICE`, and `packages/{core,gateway,cli}/{LICENSE,NOTICE}` byte-identical (Apache-2.0 with `affaan-m/ECC` `v2.2.3` MIT attribution).
- Release tags (`vX.Y.Z`) must match `version` across root `package.json` and all three workspace `package.json` manifests.
