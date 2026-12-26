# Security Policy

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately through GitHub Private Vulnerability Reporting (Security Advisories) on this repository rather than opening a public issue.

If private advisory submission is unavailable, contact the maintainers at `security@example.com` (replace with your organization's security alias when mirroring). Include:

- Affected component (`core`, `gateway`, `cli`, `actions`, `workflows`, or `docker`)
- Minimal reproduction steps or proof-of-concept payload
- Expected fail-closed behavior vs. observed behavior

## Core Security Invariants

`ecc-github-agents` enforces fail-closed defaults across every execution boundary:

1. **Zero Provider Keys in GitHub Runners:** CI jobs never hold raw LLM provider keys; they mint short-lived GitHub OIDC JWTs (`RS256`, `aud: ecc-llm-gateway`) verified by the centralized gateway.
2. **Zero `pull_request_target` and Zero `actions/cache`:** Eliminates pwn-request and Actions cache poisoning primitives by construction.
3. **Immutable Container & `.git:ro` Isolation:** Write-plane containers run non-root with `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, and `.git` mounted read-only; host git invocations pass `-c core.hooksPath=/dev/null -c core.fsmonitor=false`.
4. **Zero `Bash`/`Write`/`Edit` on Reviewers:** All 33 PR review dimensions inspect bounded, sanitized diff JSON only and never execute PR-supplied scripts.
5. **Four Non-Bypassable Human Gates:** Plan approval (`planSha256`), CODEOWNER merge (automation never submits `APPROVE`), Memory PR sign-off (`.ecc/memory/team/`, `trust: unreviewed`), and break-glass escalation (`agent:needs-human`).
6. **Lifecycle-Script-Disabled Installs:** All CI installs enforce `npm ci --ignore-scripts` and pure-JS runtime dependencies.
