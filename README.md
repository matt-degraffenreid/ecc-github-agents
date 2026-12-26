# `ecc-github-agents`

Open-source, event-driven GitHub Agents Automation Pipeline implementing the `affaan-m/ECC` (`v2.2.3`) harness architecture for production CI/CD with **Three-Plane Isolation**, zero raw provider keys on CI runners, deterministic anti-green-fake verification, and four composable import surfaces.

## Composable OSS Import Surfaces

External repositories can adopt any single layer or the full autonomous SDLC pipeline via pinned commit SHAs, npm packages, or signed OCI digests:

1. **Reusable GitHub Workflows** (`.github/workflows/reusable-agent-{plan,tdd,review,memory}.yml`) + thin caller templates (`templates/workflows/*.yml`).
2. **Standalone Composite Actions** (`actions/{static-gates,config-protection-guard,red-proof-gate}/action.yml`).
3. **npm Packages & `ecc-ci` CLI** (`@ecc-github-agents/core`, `@ecc-github-agents/gateway`, `@ecc-github-agents/cli` including `ecc-ci init`).
4. **Signed Non-Root OCI Images** (`ghcr.io/<owner>/ecc-ci-runner` and `ghcr.io/<owner>/ecc-llm-gateway`).

## Architecture & Spec-Driven Design (SDD) Status

This repository follows strict **Spec-Driven Design (SDD)**: all architectural contracts, security boundaries, schemas, parallel execution lanes, and verification gates are locked prior to production code implementation.

- **Master SDD Plan:** [docs/spec/ecc-github-agents/master-plan.md](docs/spec/ecc-github-agents/master-plan.md)
- **Parallel Execution Plan:** [docs/spec/ecc-github-agents/parallel-execution-plan.md](docs/spec/ecc-github-agents/parallel-execution-plan.md)

## Security & Governance

- **Three-Plane Isolation:** Untrusted analysis (zero secrets), Trusted control plane (zero `Bash` on all 33 reviewers), and Trusted write plane (`.git:ro` mounts, host-side config-protection, RED-before-GREEN proof, 4 non-bypassable Human Gates).
- **Zero-Key CI Runners:** Runners authenticate to the pluggable OIDC LLM Gateway via short-lived GitHub OIDC JWTs (`RS256`, `aud: ecc-llm-gateway`).
- See [SECURITY.md](SECURITY.md) for vulnerability disclosure and [CONTRIBUTING.md](CONTRIBUTING.md) for contributor guidelines.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution.
