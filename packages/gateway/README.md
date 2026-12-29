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
| `vertex-anthropic` | `VERTEX_PROJECT_ID`, plus `VERTEX_ACCESS_TOKEN` when `VERTEX_AUTH_MODE=static` (default); omit `VERTEX_ACCESS_TOKEN` when `VERTEX_AUTH_MODE=metadata` (optional `VERTEX_REGION` defaulting to `us-east5` or `global` for `https://aiplatform.googleapis.com`, `VERTEX_BASE_URL`, `VERTEX_METADATA_URL` restricted to `http://metadata.google.internal/computeMetadata/v1/...` or loopback `http://`, `VERTEX_MODEL_*`) |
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

## Cloud Run & Trusted Proxy Configuration

- **Port precedence (`PORT` fallback):** `GATEWAY_PORT` (`0`–`65535`) takes precedence when set; when `GATEWAY_PORT` is unset, `PORT` (`1`–`65535`, injected by platforms such as Google Cloud Run) is used, defaulting to `8787`.
- **Trusted proxy hops (`GATEWAY_TRUSTED_PROXY_HOPS`):** Integer in `[0, 10]` (default `0`). When `0`, pre-auth rate limiting keys strictly on `req.socket.remoteAddress`. When `> 0`, `derivePreAuthRateLimitKey` extracts the `N`-th rightmost valid IP from `X-Forwarded-For` (e.g., `1` behind Cloud Run GFE directly, `2` behind External ALB + Cloud Run GFE) and falls back safely to `req.socket.remoteAddress` on missing, short, or invalid headers.
- **Vertex AI Global & Cloud Run deployment guide:** See [Google Cloud Run + Vertex AI Global Deployment Guide](../../deploy/gcp/README.md) and [`deploy/gcp/cloud-run-service.yaml`](../../deploy/gcp/cloud-run-service.yaml).

## Programmatic Exports

Exports `createGatewayServer`, `loadGatewayConfig`, `GatewayConfigError`, `OidcVerifier`, `AuthError`, `BudgetEnforcer`, `SlidingWindowRateLimiter`, `JsonlLedgerStore`, `createProviderAdapter`, `GcpMetadataTokenProvider`, `DEFAULT_GCP_METADATA_TOKEN_URL`, `DEFAULT_SECURITY_HEADERS`, `derivePreAuthRateLimitKey`, and TypeScript types including `VertexAuthMode`, `GcpAccessTokenProvider`, `GcpMetadataTokenProviderOptions`, and `GcpMetadataTokenResponse`.

## Attribution & License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution, including `affaan-m/ECC` (`v2.2.3`, MIT License).
