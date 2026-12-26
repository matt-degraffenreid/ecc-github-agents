# SDD Specification — Wave 1: OIDC-Authenticated Pluggable LLM Gateway (`W1-S1`)

- **Initiative / Anchor:** `ecc-github-agents` (OSS Event-Driven GitHub Agents Automation Pipeline)
- **Target Codebase:** `ecc-github-agents` (consumes `@ecc-github-agents/core` and pre-scaffolded `packages/gateway/package.json` / `packages/gateway/tsconfig.json` created in Wave `0`; Lane `1A` exclusively implements `packages/gateway/src/index.ts` [new], `packages/gateway/src/server.ts` [new], `packages/gateway/src/config.ts` [new], `packages/gateway/src/auth/oidc-verifier.ts` [new], `packages/gateway/src/budget/rate-and-budget.ts` [new], `packages/gateway/src/ledger/jsonl-ledger.ts` [new], `packages/gateway/src/providers/types.ts` [new], `packages/gateway/src/providers/anthropic.ts` [new], `packages/gateway/src/providers/openai-compatible.ts` [new], `packages/gateway/src/providers/vertex-anthropic.ts` [new], `packages/gateway/src/providers/bedrock-anthropic.ts` [new], `packages/gateway/src/providers/mock.ts` [new], `packages/gateway/test/*.test.ts` [new])
- **Placement:** Wave `1` — Spec `W1-S1` of `3` (Concurrent Lane `1A` — parallel with `W1-S2`, `W1-S3`)
- **Upstream Dependencies:** [spec-w0-core-contracts-security-and-schemas.md](./spec-w0-core-contracts-security-and-schemas.md)
- **Downstream Dependents:** [spec-w2-immutable-oci-containers.md](./spec-w2-immutable-oci-containers.md), [spec-w2-real-shell-e2e-and-chaos-suite.md](./spec-w2-real-shell-e2e-and-chaos-suite.md)
- **SDD Status:** Validated — Zero Production Code Modified

---

## 1. Problem Definition

### What Is Happening Today (Fact)
- `packages/gateway` [new] does not exist yet in `ecc-github-agents`.
- Storing raw `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` secrets directly inside GitHub Actions runners exposes credentials to untrusted code execution or prompt-injected tool invocations (Simon Willison's "Lethal Trifecta").
- Upstream ECC v1 `cost-tracker.js` logged zero-token rows because local Stop hooks omit provider `usage` payloads, preventing authoritative budget enforcement.

### Why It Is a Problem
- Without an OIDC-authenticated gateway, a single compromised CI step leaks org-wide LLM API keys and enables unbounded runaway spend.
- Tying the gateway exclusively to one vendor blocks enterprises using Vertex AI, AWS Bedrock, Bifrost, or local OpenAI-compatible GPU inference servers.

### Who Is Affected
- **Security & Platform Teams:** Require zero raw provider keys on CI runners, repository/workflow OIDC allowlists, outbound prompt redaction, and auditable USD ledgers.
- **Self-Hosted & Sovereign Operators:** Require pluggable `openai-compatible` / local GPU routing alongside enterprise cloud providers and an offline `mock` backend for deterministic CI testing.

---

## 2. Scope

### In Scope
- Implement `@ecc-github-agents/gateway` (`packages/gateway/**` [new]) using Node `22` native `http` server + `jose` (`RS256` JWKS verification) + `@ecc-github-agents/core` schemas and structured logger.
- **HTTP Endpoints (Allow-Listed Methods Only: `GET`, `POST`):**
  - `GET /healthz`: Unauthenticated liveness probe returning `{ status: "ok", provider, authMode }`.
  - `GET /readyz`: Readiness probe checking active provider config and ledger writability (`200` or `503`).
  - `POST /v1/complete`: Authenticated LLM inference proxy with tier routing (`fast`, `standard`, `reasoning`), prompt-cache prefix tagging (`cache_control: { type: "ephemeral" }`), outbound secret redaction, authoritative USD billing, and signed `TelemetryReceiptV1` response.
  - `GET /v1/ledger/summary`: Authenticated read-only per-run/per-repo/daily spend aggregation.
- **Authentication Modes:**
  - `oidc` (production default): Verifies GitHub Actions OIDC JWT via JWKS (`algorithms: ["RS256"]` hardcoded; rejects `alg: none`; validates `iss`, `aud: "ecc-llm-gateway"`, `exp`, `nbf`, `repository` allowlist, and `job_workflow_ref` allowlist) **before** parsing request JSON bodies.
  - `dev-loopback`: Loopback-only (`127.0.0.1` / `::1`) shared-token auth (constant-time `crypto.timingSafeEqual`, minimum 32-byte token from env, never hardcoded) strictly refused at startup when `GITHUB_ACTIONS=true` or `NODE_ENV=production` or host is non-loopback.
- **Pluggable Provider Adapters (`providers/`):** `anthropic`, `openai-compatible` (Bifrost/vLLM/SGLang/Ollama), `vertex-anthropic`, `bedrock-anthropic`, and deterministic offline `mock` (supports programmable canned responses, fault injection, and cost simulation for E2E tests).
- **Rate Limiter, Budget Enforcer & Atomic JSONL Ledger (`ecc.state-store.v1`):** In-memory sliding-window per-repo/per-run RPM limiter, per-step/per-run/daily USD caps (returning `402 Budget Exceeded`), and pluggable `LedgerStore` interface with default append-only atomic JSONL implementation (`0o600` file permissions, bounded rotation).

### Out of Scope
- Multi-region distributed Redis cluster or external Postgres deployment (exposed strictly as a clean `LedgerStore` / `RateLimiter` TypeScript interface for enterprise adapters).
- Public internet TLS termination (assumed behind enterprise reverse proxy / ingress or loopback in dev/test; gateway enforces strict security headers regardless).

---

## 3. User Flows

### Flow 1 — CI Job Executes OIDC-Authenticated Completion
1. **Entry Point:** `ecc-ci` runner mints a GitHub OIDC JWT (`aud: ecc-llm-gateway`) and sends `POST /v1/complete` with `Authorization: Bearer <jwt>`.
2. **Action:** Gateway enforces HTTP method allowlist -> rate limit -> OIDC `RS256` JWT + repo/workflow allowlist verification -> body size cap (`<= 512 KB`) + Zod schema parse -> pre-call budget reserve -> outbound secret redaction -> provider dispatch with narrow retry policy (`429`/`5xx` max 3 retries; `0` retries on `400`/`401`/`403`) -> authoritative response-envelope USD computation -> JSONL ledger append.
3. **Outcome:** Returns HTTP `200` with `GatewayResponseV1` containing model output, token counts, authoritative `costUsd`, and HMAC/SHA receipt metadata.

### Flow 2 — Local Developer / Offline E2E Runs Loopback Mock Mode
1. **Entry Point:** Test harness starts gateway on `127.0.0.1:<ephemeral-port>` with `GATEWAY_AUTH_MODE=dev-loopback`, `GATEWAY_PROVIDER=mock`, and CSPRNG `GATEWAY_DEV_TOKEN`.
2. **Action:** `ecc-ci` posts requests over `http://127.0.0.1:<port>/v1/complete` using `Authorization: Bearer <dev-token>`.
3. **Outcome:** Gateway executes full auth, redaction, cap enforcement, and JSONL ledger writes deterministically with zero external network calls.

---

## 4. UI / Operator States

| Surface | Default | Loading | Error | Empty | Success |
|---|---|---|---|---|---|
| **`POST /v1/complete`** | Listening on `127.0.0.1:8787` (dev/test) or configured bind host | Authenticating OIDC JWT, checking budget, awaiting upstream provider response | `401` invalid JWT, `403` repo/workflow denied, `402` budget cap exceeded, `405` disallowed method, `413` payload too large, `429` rate limited, `502`/`504` upstream failure (generic sanitized body; zero stack traces) | Empty `messages` array rejected with `400 INVALID_REQUEST` | `200 OK` JSON `GatewayResponseV1` with authoritative `usage` and `costUsd` |
| **`GET /healthz` & `GET /readyz`** | Ready immediately after config validation | Verifying ledger directory writability and provider readiness | `503 NOT_READY` with `{ status: "unready", reason }` when ledger path is unwritable or provider config invalid | Zero prior requests returns `200` with `records: 0` | `200 OK` JSON status with security headers |
| **`GET /v1/ledger/summary`** | Append-only JSONL ledger initialized (`0o600`) | Aggregating JSONL rows for caller repository | `401`/`403` on missing/unauthorized bearer token | Zero logged runs returns `{ totalCostUsd: 0, runCount: 0, dailyCostUsd: 0 }` | `200 OK` JSON spend summary |
| **Gateway Process Lifecycle** | Config validated at startup; fails closed on missing required env vars | Draining active HTTP requests on `SIGTERM`/`SIGINT` (`<= 10s` timeout) | Exits `1` with single structured JSON `critical` event on invalid startup config (never binds open port) | No-op graceful shutdown when zero in-flight requests | Clean `0` exit after flushing ledger file descriptors |

---

## 5. Business Logic

1. **Startup Fail-Closed Configuration Guard:**
   - `IF` `GATEWAY_AUTH_MODE === "oidc"` AND (`GATEWAY_ALLOWED_REPOS` is unset or empty `""`) `-> THEN` refuse startup and exit `1` (`MISSING_REPO_ALLOWLIST`).
   - `IF` `GATEWAY_AUTH_MODE === "dev-loopback"` AND (`GITHUB_ACTIONS === "true"` OR `NODE_ENV === "production"` OR `GATEWAY_HOST` is not in `["127.0.0.1", "::1", "localhost"]` OR `GATEWAY_DEV_TOKEN.length < 32`) `-> THEN` refuse startup and exit `1` (`UNSAFE_DEV_LOOPBACK`).
   - `IF` `GATEWAY_PROVIDER` is not `"mock"` AND required provider credential env var is missing/empty `-> THEN` refuse startup and exit `1` (`MISSING_PROVIDER_CREDENTIAL`; zero hardcoded fallback keys).
2. **Strict Request Validation Precedence (`POST /v1/complete`):**
   - Execute strictly in order: (1) HTTP method check (`POST` only -> else `405`), (2) per-IP/token rate limit (`429`), (3) authentication + repo/workflow allowlist (`401`/`403`) **before** reading body, (4) `Content-Length` & streaming byte cap `<= 524288` bytes (`413`), (5) JSON parse + `GatewayRequestSchema` validation (`400`), (6) step/run/daily USD cap check (`402`), (7) outbound prompt secret redaction, (8) upstream dispatch + authoritative billing + ledger append.
3. **JWT Verification Contract (`oidc` mode):**
   - `IF` `GATEWAY_OIDC_ISSUER` or `GATEWAY_OIDC_JWKS_URL` uses `http://` AND hostname is NOT in `["127.0.0.1", "localhost", "::1"]` `-> THEN` refuse startup and exit `1` (`INSECURE_OIDC_URL`); loopback `http://` is permitted strictly for local JWKS testing.
   - `IF` JWT header `alg !== "RS256"` OR `alg === "none"` `-> THEN` reject with `401 INVALID_TOKEN`.
   - Verify signature via `jose` `createRemoteJWKSet(GATEWAY_OIDC_JWKS_URL)` with hardcoded `algorithms: ["RS256"]`, `issuer: GATEWAY_OIDC_ISSUER`, `audience: GATEWAY_OIDC_AUDIENCE`, clock tolerance `<= 30s`, and mandatory `exp` claim.
   - `IF` claim `repository` is not in `GATEWAY_ALLOWED_REPOS` OR (`GATEWAY_ALLOWED_WORKFLOWS` is configured AND `job_workflow_ref` does not match allowlist) `-> THEN` reject with `403 FORBIDDEN_CALLER`.
4. **Budget Reservation & Tier Routing:**
   - `IF` `runSpentUsd >= request.maxBudgetUsd` OR `dailyOrgSpentUsd >= GATEWAY_DAILY_USD_CAP` `-> THEN` reject with `402 BUDGET_EXCEEDED` before invoking any upstream LLM provider.
   - Never silently downgrade `reasoning` tier (`verify-findings` skeptic) to `fast` tier; on upstream exhaustion for `reasoning`, return `502 UPSTREAM_EXHAUSTED` so callers fail closed.
   - Retry upstream HTTP calls ONLY on `429`, `500`, `502`, `503`, `504`, `529`, or network timeout (`maxRetries = 3`, exponential backoff + jitter); enforce `0` retries on `400`, `401`, `403`, `422`.
5. **Default Security Headers, Startup Event & Structured Logging:**
   - Attach on every HTTP response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and zero `Access-Control-Allow-Origin: *`.
   - Upon `server.listen()` binding, emit exactly one structured JSON startup readiness line to stdout: `{ "level": "info", "event": "gateway_listening", "host": "<boundHost>", "port": <actualPort>, "authMode": "<authMode>", "provider": "<provider>" }`.
   - Log 4xx responses at `warn` (never `error`); never log `Authorization` headers, JWTs, API keys, or prompt/completion text (log opaque `requestId`, `runId`, `repository`, `tier`, `statusCode`, `costUsd`, `latencyMs` only).

---

## 6. Edge Cases

| ID | Scenario | Expected System Behavior |
|---|---|---|
| `EC-01` | Client sends `TRACE /v1/complete` or `DELETE /v1/complete` | Returns `405 Method Not Allowed` with `Allow: POST` header before auth/body reads. |
| `EC-02` | Oversized chunked body (`> 512 KB`) without `Content-Length` header | Stream byte counter aborts socket immediately upon exceeding `524288` bytes and returns `413 Payload Too Large`. |
| `EC-03` | Concurrent requests for the same `runId` race past per-run USD cap | Synchronous in-process reservation map tracks `pendingReservedUsd + spentUsd` atomically before awaiting upstream `fetch()`, reconciling exact billed cost in `finally`. |
| `EC-04` | Prompt contains leaked GitHub token or PEM private key header | `redactSecrets()` scrubs all outbound prompt messages prior to upstream HTTP dispatch and increments `redactionCount` in ledger metadata (without logging the secret). |
| `EC-05` | JSONL ledger file grows past `50 MB` (`GATEWAY_LEDGER_MAX_BYTES`) | Rotates to `<ledger>.1.jsonl` (`0o600`) retaining at most `3` archives so ephemeral container disks never exhaust. |
| `EC-06` | Upstream provider returns malformed JSON or missing `usage` fields | Fails closed with `502 INVALID_UPSTREAM_RESPONSE` and records an error telemetry row rather than logging zero-cost phantom success. |
| `EC-07` | Test suite launches gateway without specifying `GATEWAY_HOST` | Default `GATEWAY_HOST` is strictly `127.0.0.1` (never `0.0.0.0`) so test instances are unreachable from external interfaces. |

---

## 7. Data Structures

### 7.1 Configuration / Environment Contract
| Name | Type / Format | Default (Unset) | Empty Value (`""`) Behavior | Required in Prod |
|---|---|---|---|---|
| `GATEWAY_HOST` | IP / hostname | `127.0.0.1` | Fails startup (`INVALID_HOST`) | `No` |
| `GATEWAY_PORT` | Integer `0..65535` | `8787` | Fails startup (`INVALID_PORT`) | `No` |
| `GATEWAY_AUTH_MODE` | `oidc \| dev-loopback` | `oidc` | Fails startup (`INVALID_AUTH_MODE`) | `Yes` |
| `GATEWAY_OIDC_ISSUER` | `https://...` (or loopback `http://`) | `https://token.actions.githubusercontent.com` | Fails startup in `oidc` mode | `Yes` (`oidc`) |
| `GATEWAY_OIDC_JWKS_URL` | `https://...` (or loopback `http://`) | `https://token.actions.githubusercontent.com/.well-known/jwks` | Fails startup in `oidc` mode | `Yes` (`oidc`) |
| `GATEWAY_OIDC_AUDIENCE` | Non-empty string | `ecc-llm-gateway` | Fails startup in `oidc` mode | `Yes` (`oidc`) |
| `GATEWAY_ALLOWED_REPOS` | Comma-separated `owner/repo` | Unset | Fails startup in `oidc` mode (`MISSING_REPO_ALLOWLIST`) | `Yes` (`oidc`) |
| `GATEWAY_ALLOWED_WORKFLOWS` | Comma-separated workflow ref prefixes | Unset (optional) | Treated as unset when omitted; rejected if whitespace-only | `No` |
| `GATEWAY_DEV_TOKEN` | Secret `>= 32` chars | Unset | Fails startup in `dev-loopback` mode | `No` (dev only) |
| `GATEWAY_PROVIDER` | `anthropic \| openai-compatible \| vertex-anthropic \| bedrock-anthropic \| mock` | `anthropic` | Fails startup (`INVALID_PROVIDER`) | `Yes` |
| `ECC_MOCK_SCENARIO` | Scenario JSON path (`mock` provider only) | Unset (default deterministic mock) | Treated as unset (default deterministic mock) | `No` (test only) |
| `GATEWAY_DAILY_USD_CAP` | Finite float `> 0` | `250` | Fails startup (`INVALID_CAP`) | `No` |
| `GATEWAY_LEDGER_PATH` | Absolute or relative file path | `./.ecc-ledger/usage.jsonl` | Fails startup (`INVALID_LEDGER_PATH`) | `No` |
| `GATEWAY_RPM_LIMIT` | Integer `>= 1` | `120` | Fails startup (`INVALID_RPM`) | `No` |

### 7.2 Schemas, Wire Payloads & Storage Keys
```text
// Startup Readiness Event (stdout JSON line on server.listen):
{ "level": "info", "event": "gateway_listening", "host": "127.0.0.1", "port": 54321, "authMode": "oidc", "provider": "mock" }

// Mock Provider Scenario File Contract (loaded when GATEWAY_PROVIDER=mock & ECC_MOCK_SCENARIO is set):
{ "responses": Array<{ "matchAgent"?: string, "status"?: number, "content": string, "inputTokens": number, "outputTokens": number, "costUsd": number }> }

// JSONL Ledger Row (ecc.state-store.v1 compatible, mode 0o600)
{
  "schemaVersion": "ecc.state-store.v1",
  "recordType": "llm_completion",
  "timestamp": "2026-12-26T19:00:00.000Z",
  "requestId": "req_<uuid>",
  "runId": "123456789",
  "repository": "owner/repo",
  "agent": "code-reviewer",
  "tier": "standard",
  "provider": "openai-compatible",
  "model": "model-id",
  "inputTokens": 4200,
  "cachedInputTokens": 3100,
  "outputTokens": 450,
  "costUsd": 0.01842,
  "redactionCount": 0,
  "status": "ok" | "budget_exceeded" | "upstream_error"
}
```

---

## 8. Permissions & Roles

| Principal / Role | Target Resource / Action | Auth Mechanism & Condition | Failure Behavior |
|---|---|---|---|
| **Unauthenticated Probe** | `GET /healthz`, `GET /readyz` | Public liveness/readiness only (zero sensitive config disclosed) | `405` on non-GET; `503` when unready |
| **GitHub Actions Job (`oidc`)** | `POST /v1/complete`, `GET /v1/ledger/summary` | Bearer OIDC JWT verified with hardcoded `RS256`, `iss`, `aud`, `exp`, `repository` allowlist, optional `job_workflow_ref` allowlist | `401` invalid/expired/alg-none JWT; `403` unlisted repo/workflow |
| **Local Test / Dev Harness (`dev-loopback`)** | `POST /v1/complete`, `GET /v1/ledger/summary` | Loopback socket (`127.0.0.1`/`::1`) + constant-time `GATEWAY_DEV_TOKEN` (`>= 32` chars); banned when `GITHUB_ACTIONS=true` or `NODE_ENV=production` | Startup exit `1` on unsafe env; `401` on wrong/missing bearer token |

---

## 9. Acceptance Criteria

1. **`AC-W1A-01` (Security Verification — AuthN, AuthZ & Fail-Closed Startup):** Unit tests prove: (a) missing `GATEWAY_ALLOWED_REPOS` in `oidc` mode fails startup, (b) `dev-loopback` fails startup when `GITHUB_ACTIONS=true` or `GATEWAY_HOST=0.0.0.0`, (c) `alg: none` and `HS256` tokens fail with `401`, (d) valid `RS256` JWT (signed with ephemeral test RSA keypair + local JWKS endpoint on `127.0.0.1`) passes for allowlisted repo and returns `403` for unlisted repo or workflow ref.
2. **`AC-W1A-02` (Security Verification — HTTP Hardening, Rate Limit & Zero Secret Logging):** Tests prove disallowed methods return `405`, bodies `> 512 KB` return `413`, burst above `GATEWAY_RPM_LIMIT` returns `429`, every response emits `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, and strict CSP, and captured stdout logs contain zero bearer tokens, API keys, or prompt payloads (with 4xx logged at `warn`).
3. **`AC-W1A-03` (Pluggable Providers & Authoritative Billing):** Tests verify `mock`, `anthropic`, `openai-compatible`, `vertex-anthropic`, and `bedrock-anthropic` adapters format requests (including prompt-cache markers where supported), parse authoritative `usage` envelopes, enforce per-run and daily `402` caps under concurrent in-flight calls, and write `0o600` JSONL ledger rows.
4. **`AC-W1A-04` (Build, Lint & Coverage Floor):** `npm --workspace=@ecc-github-agents/gateway run build && npm --workspace=@ecc-github-agents/gateway test` passes via `c8` with `>= 80%` lines, branches, functions, and statements while binding strictly to `127.0.0.1`.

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
  1. *(Security & Fail-Closed)* Initial draft lacked explicit `127.0.0.1` loopback test binding, HTTP method allowlist (`405`), and default security headers (`X-Content-Type-Options`, `X-Frame-Options`, CSP, `Cache-Control`).
  2. *(Lifecycle & Resources)* Initial draft appended infinitely to `usage.jsonl` without rotation bounds or concurrent in-flight USD reservation accounting.
  3. *(Contract & Wire Parity)* Initial draft did not hard-block `dev-loopback` when `GITHUB_ACTIONS=true` or require `>= 32`-char CSPRNG dev token.
- **Refinements Applied:** Added strict HTTP header/method/rate-limit rules and `127.0.0.1` test-binding invariants (Sections 2, 5, 6, 9), added `pendingReservedUsd` concurrency accounting + `50 MB` JSONL rotation (`0o600`, max 3 archives) (Section 6), and locked `dev-loopback` startup refusal rules (Sections 5, 8).
- **Mechanical Gate Result:** `check_sdd_spec.py --strict --public-repo`: `PASS (0 errors, 0 warnings)`
- **Final Completeness Score:** `9.6 / 10`
- **Gate Verdict:** **`GO`**
