# `@ecc-github-agents/gateway`

OIDC-authenticated, pluggable LLM gateway with fail-closed startup validation, per-run/daily USD budget enforcement, outbound secret redaction, and append-only `0o600` JSONL usage ledger for `ecc-github-agents`.

Pure-JavaScript ESM package (`Node >= 22.0.0`, zero native `node-gyp` addons, compatible with `npm ci --ignore-scripts`).

## Installation

```bash
npm install --ignore-scripts @ecc-github-agents/gateway
```

## Supported LLM Providers (`GATEWAY_PROVIDER`)

| Provider | Required Environment Variables |
|---|---|
| `anthropic` (default) | `ANTHROPIC_API_KEY` (optional `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL_{FAST,STANDARD,REASONING}`) |
| `openai-compatible` | `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_BASE_URL` (optional `OPENAI_COMPATIBLE_MODEL_{FAST,STANDARD,REASONING}`) |
| `vertex-anthropic` | `VERTEX_PROJECT_ID`, `VERTEX_ACCESS_TOKEN` (optional `VERTEX_REGION`, `VERTEX_BASE_URL`, `VERTEX_MODEL_*`) |
| `bedrock-anthropic` | `AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` (optional `AWS_REGION`, `BEDROCK_BASE_URL`, `BEDROCK_MODEL_*`) |
| `mock` | None (optional `ECC_MOCK_SCENARIO`, test-only `ECC_MOCK_CAPTURE_PATH`) |

## HTTP Endpoints

- `GET /healthz`: Liveness probe (`200 { status: "ok", provider, authMode }`).
- `GET /readyz`: Readiness probe checking provider configuration and ledger directory writability (`200` / `503`).
- `GET /v1/ledger/summary`: Authenticated repository-scoped spend summary (`totalCostUsd`, `runCount`, `dailyCostUsd`).
- `POST /v1/complete`: Authenticated completion proxy enforcing rate limits (`429`), OIDC `RS256` + `repository`/`job_workflow_ref` allowlist (`401`/`403`), `<= 512 KB` body cap (`413`), schema validation (`400`), synchronous USD budget reservation (`402`), outbound secret redaction, Anthropic prompt-cache marking, narrow upstream retry (`502`), and `ecc.state-store.v1` JSONL ledger persistence.

## Running the Gateway

Production OIDC mode (fail-closed — requires `GATEWAY_ALLOWED_REPOS`):

```bash
GATEWAY_HOST=127.0.0.1 \
GATEWAY_PORT=8787 \
GATEWAY_AUTH_MODE=oidc \
GATEWAY_ALLOWED_REPOS="owner/repo" \
GATEWAY_PROVIDER=anthropic \
ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" \
node node_modules/@ecc-github-agents/gateway/dist/index.js
```

Local non-CI loopback development (`dev-loopback` is hard-blocked whenever `GITHUB_ACTIONS=true` or `NODE_ENV=production`):

```bash
GATEWAY_HOST=127.0.0.1 \
GATEWAY_PORT=8787 \
GATEWAY_AUTH_MODE=dev-loopback \
GATEWAY_DEV_TOKEN="$(openssl rand -hex 24)" \
GATEWAY_PROVIDER=mock \
node node_modules/@ecc-github-agents/gateway/dist/index.js
```

## Programmatic Exports

Exports `createGatewayServer`, `loadGatewayConfig`, `GatewayConfigError`, `OidcVerifier`, `AuthError`, `BudgetEnforcer`, `SlidingWindowRateLimiter`, `JsonlLedgerStore`, `createProviderAdapter`, and `DEFAULT_SECURITY_HEADERS`.

## Attribution & License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution, including `affaan-m/ECC` (`v2.2.3`, MIT License).
