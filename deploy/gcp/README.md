# Deploying `ecc-llm-gateway` to Google Cloud Run + Vertex AI Global

This runbook covers **Stage 1** production deployment of `@ecc-github-agents/gateway` (`ecc-llm-gateway`) on Google Cloud Run using Vertex AI Model Garden's **Global** Anthropic endpoint (`vertex-anthropic`) with keyless GCP metadata-server OAuth2 authentication.

## Architecture & Locked Decisions (`D1`–`D3`)

| Decision | Configuration | Rationale |
|---|---|---|
| `D1`: Vertex AI Global + Metadata Auth | `GATEWAY_PROVIDER=vertex-anthropic`, `VERTEX_REGION=global` (`https://aiplatform.googleapis.com`), `VERTEX_AUTH_MODE=metadata` | Avoids the +10% regional endpoint surcharge, preserves Anthropic `cache_control` prompt caching, and fetches short-lived OAuth2 tokens from `metadata.google.internal` with `Metadata-Flavor: Google` (300s pre-expiry single-flight refresh, `401` single-retry recovery, zero static keys). |
| `D2`: Stage 1 Single-Instance Cloud Run + BigQuery Sink | `minScale: "1"`, `maxScale: "1"`, `containerConcurrency: 80`, `containerPort: 8787`, `timeoutSeconds: 300`, Cloud Logging JSON → BigQuery | Keeps in-process `BudgetEnforcer` caps (`GATEWAY_DAILY_USD_CAP`, `GATEWAY_PR_USD_CAP`) exact on a single warm instance while exporting structured JSON logs to BigQuery for durable auditability. |
| `D3`: External ALB + Cloud Armor + Gateway OIDC | `run.googleapis.com/ingress: internal-and-cloud-load-balancing`, `--no-invoker-iam-check`, `GATEWAY_AUTH_MODE=oidc`, `GATEWAY_TRUSTED_PROXY_HOPS=2` | Preserves existing GitHub Actions `RS256` OIDC caller workflows (`aud: ecc-llm-gateway`) while enforcing edge WAF/rate limits at Cloud Armor and extracting the rightmost untrusted client IP across ALB + Cloud Run GFE hops. |

> **Important:** All commands below use placeholders (`<PROJECT_ID>`, `<REGION>`, `<IMAGE_TAG>`, `<GATEWAY_DOMAIN>`). Replace `<PROJECT_ID>` with your target GCP project ID when executing against a live environment.

---

## 1. Prerequisites & API Enablement

Ensure `gcloud` (v460+ recommended) and `docker` are authenticated against your target project, then enable the required APIs:

```bash
export PROJECT_ID="<PROJECT_ID>"
export REGION="us-east5"
export IMAGE_TAG="<IMAGE_TAG>"

gcloud services enable \
  run.googleapis.com \
  aiplatform.googleapis.com \
  artifactregistry.googleapis.com \
  compute.googleapis.com \
  logging.googleapis.com \
  bigquery.googleapis.com \
  --project="${PROJECT_ID}"
```

Confirm that Anthropic models on Vertex AI Model Garden are enabled in `${PROJECT_ID}` for the `global` endpoint.

---

## 2. Build & Push `docker/Dockerfile.ecc-gateway` to Artifact Registry

Create a regional Artifact Registry Docker repository (if not already present) and push the immutable, non-root (`10001:10001`) gateway image built from `docker/Dockerfile.ecc-gateway`:

```bash
gcloud artifacts repositories create ecc-gateway \
  --repository-format=docker \
  --location="${REGION}" \
  --description="Immutable OCI images for ecc-llm-gateway" \
  --project="${PROJECT_ID}"

gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet

docker build \
  -f docker/Dockerfile.ecc-gateway \
  -t "${REGION}-docker.pkg.dev/${PROJECT_ID}/ecc-gateway/ecc-llm-gateway:${IMAGE_TAG}" \
  .

docker push "${REGION}-docker.pkg.dev/${PROJECT_ID}/ecc-gateway/ecc-llm-gateway:${IMAGE_TAG}"
```

Record the pushed `@sha256:...` digest if you prefer pinning by immutable digest in `deploy/gcp/cloud-run-service.yaml`.

---

## 3. Create Dedicated Least-Privilege Service Account

Create a dedicated runtime Service Account with **only** `roles/aiplatform.user` (no Secret Manager, Owner, or Editor roles):

```bash
gcloud iam service-accounts create ecc-llm-gateway \
  --display-name="ECC LLM Gateway Runtime" \
  --project="${PROJECT_ID}"

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:ecc-llm-gateway@<PROJECT_ID>.iam.gserviceaccount.com" \
  --role="roles/aiplatform.user" \
  --condition=None
```

Ensure the deploying principal holds `roles/artifactregistry.writer`, `roles/run.admin`, and `roles/iam.serviceAccountUser` on `ecc-llm-gateway@<PROJECT_ID>.iam.gserviceaccount.com`.

---

## 4. Deploy Cloud Run Service (`deploy/gcp/cloud-run-service.yaml`)

Before applying [`cloud-run-service.yaml`](cloud-run-service.yaml), update the placeholder values in your deployment copy:

1. Replace `<PROJECT_ID>` in `serviceAccountName`, `image`, and `VERTEX_PROJECT_ID`.
2. Replace `<IMAGE_TAG>` with the pushed tag (or `@sha256:<DIGEST>`).
3. Set `GATEWAY_ALLOWED_REPOS` from `example-org/example-repo` to your comma-separated `owner/repo` allowlist (and optionally configure `GATEWAY_ALLOWED_WORKFLOWS`, `GATEWAY_DAILY_USD_CAP`, `GATEWAY_PR_USD_CAP`, and `GATEWAY_MAX_STEP_USD`).

Verify the manifest preserves all Stage 1 invariants:

- `run.googleapis.com/ingress: internal-and-cloud-load-balancing`
- `autoscaling.knative.dev/minScale: "1"` and `autoscaling.knative.dev/maxScale: "1"`
- `containerConcurrency: 80` and `timeoutSeconds: 300`
- `containerPort: 8787`, `startupProbe` on `/readyz`, and `livenessProbe` on `/healthz`
- `GATEWAY_AUTH_MODE=oidc`, `GATEWAY_PROVIDER=vertex-anthropic`, `VERTEX_AUTH_MODE=metadata`, `VERTEX_REGION=global`, `GATEWAY_TRUSTED_PROXY_HOPS=2`, and zero static API keys

Deploy declaratively and disable Cloud Run invoker IAM checks (so GitHub Actions runners authenticate via gateway OIDC `RS256` tokens behind External ALB + Cloud Armor per `D3`):

```bash
gcloud run services replace deploy/gcp/cloud-run-service.yaml \
  --region="${REGION}" \
  --project="${PROJECT_ID}"

gcloud run services update ecc-llm-gateway \
  --no-invoker-iam-check \
  --region="${REGION}" \
  --project="${PROJECT_ID}"
```

> **Note:** With `run.googleapis.com/ingress: internal-and-cloud-load-balancing`, direct requests to the default `*.run.app` URL from the public internet are rejected by Cloud Run ingress; external traffic must traverse the Global External ALB configured below.

---

## 5. Global External ALB + Cloud Armor Edge Protection

Provision a Global External Application Load Balancer fronting a Serverless NEG for `ecc-llm-gateway`, with a Cloud Armor security policy attached to the backend service:

```bash
# 1. Serverless NEG targeting Cloud Run service
gcloud compute network-endpoint-groups create ecc-gateway-neg \
  --region="${REGION}" \
  --network-endpoint-type=serverless \
  --cloud-run-service=ecc-llm-gateway \
  --project="${PROJECT_ID}"

# 2. Cloud Armor security policy (edge WAF + IP rate limit)
gcloud compute security-policies create ecc-gateway-armor \
  --description="Edge WAF and IP rate limit for ecc-llm-gateway" \
  --project="${PROJECT_ID}"

gcloud compute security-policies rules create 1000 \
  --security-policy=ecc-gateway-armor \
  --expression="true" \
  --action=throttle \
  --rate-limit-threshold-count=120 \
  --rate-limit-threshold-interval-sec=60 \
  --conform-action=allow \
  --exceed-action=deny-429 \
  --enforce-on-key=IP \
  --project="${PROJECT_ID}"

# 3. Backend service + security policy attachment
gcloud compute backend-services create ecc-gateway-backend \
  --global \
  --load-balancing-scheme=EXTERNAL_MANAGED \
  --project="${PROJECT_ID}"

gcloud compute backend-services update ecc-gateway-backend \
  --global \
  --security-policy=ecc-gateway-armor \
  --project="${PROJECT_ID}"

gcloud compute backend-services add-backend ecc-gateway-backend \
  --global \
  --network-endpoint-group=ecc-gateway-neg \
  --network-endpoint-group-region="${REGION}" \
  --project="${PROJECT_ID}"
```

Complete the HTTPS frontend by creating a URL map (`ecc-gateway-url-map`), Google-managed SSL certificate (`--domains=<GATEWAY_DOMAIN>`), target HTTPS proxy, reserved global IPv4 address, and global forwarding rule (`--ports=443`) pointing to `ecc-gateway-backend`.

> **Trusted Proxy Hops (`GATEWAY_TRUSTED_PROXY_HOPS`):** Behind External ALB + Cloud Run GFE, two trusted proxies append to `X-Forwarded-For`, so `cloud-run-service.yaml` sets `GATEWAY_TRUSTED_PROXY_HOPS=2`. If you expose Cloud Run directly without an external load balancer, set `GATEWAY_TRUSTED_PROXY_HOPS=1`.

---

## 6. Cloud Logging JSON → BigQuery Audit Sink

`ecc-llm-gateway` emits structured single-line JSON logs to `stdout`. Route those logs into a date-partitioned BigQuery dataset for audit and spend queries:

```bash
bq --location=US mk --dataset "${PROJECT_ID}:ecc_gateway_audit"

gcloud logging sinks create ecc-gateway-bq-sink \
  "bigquery.googleapis.com/projects/${PROJECT_ID}/datasets/ecc_gateway_audit" \
  --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="ecc-llm-gateway"' \
  --use-partitioned-tables \
  --project="${PROJECT_ID}"
```

Retrieve the sink's `writerIdentity` with `gcloud logging sinks describe ecc-gateway-bq-sink --project="${PROJECT_ID}"` and grant it `roles/bigquery.dataEditor` on `ecc_gateway_audit`:

```bash
SINK_WRITER="$(gcloud logging sinks describe ecc-gateway-bq-sink --project="${PROJECT_ID}" --format='value(writerIdentity)')"

bq query --use_legacy_sql=false "SELECT 1" >/dev/null 2>&1 || true
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="${SINK_WRITER}" \
  --role="roles/bigquery.dataEditor" \
  --condition=None
```

*(For least privilege at dataset scope, grant `roles/bigquery.dataEditor` directly on the `ecc_gateway_audit` dataset via `bq` / IAM dataset policy instead of project-level binding.)*

---

## 7. Post-Deploy Verification

1. **Liveness and readiness probes (through External ALB):**

   ```bash
   curl -fsS "https://<GATEWAY_DOMAIN>/healthz"
   # Expected: {"status":"ok","provider":"vertex-anthropic","authMode":"oidc","uptimeSeconds":...}

   curl -fsS "https://<GATEWAY_DOMAIN>/readyz"
   # Expected: {"status":"ready","records":0}
   ```

2. **Fail-closed unauthenticated check:**

   ```bash
   curl -i -sS -X POST "https://<GATEWAY_DOMAIN>/v1/complete" \
     -H "Content-Type: application/json" \
     -d '{}'
   # Expected: HTTP/2 401 (INVALID_TOKEN) before reading request body
   ```

3. **Authenticated end-to-end check:** Run a GitHub Actions workflow in an allowlisted repository (`GATEWAY_ALLOWED_REPOS`) with `id-token: write` targeting `https://<GATEWAY_DOMAIN>`, confirm `POST /v1/complete` and `GET /v1/ledger/summary` return `200`, and verify structured JSON log ingestion in Cloud Logging / BigQuery contains zero bearer tokens or raw secrets.

---

## 8. Rollback Procedures (`AC-06`)

### Traffic Rollback to Prior Immutable Revision (`< 30s`)

List healthy revisions and route 100% of traffic back to the prior immutable Artifact Registry revision:

```bash
gcloud run revisions list \
  --service=ecc-llm-gateway \
  --region="${REGION}" \
  --project="${PROJECT_ID}"

gcloud run services update-traffic ecc-llm-gateway \
  --to-revisions=<PREVIOUS_REVISION>=100 \
  --region="${REGION}" \
  --project="${PROJECT_ID}"
```

### Configuration-Only Rollback (Zero Code Rollback)

To restore pre-change gateway behavior without rolling back the container image:

1. Switch Vertex authentication back to static token mode (`VERTEX_AUTH_MODE=static`) with a short-lived `VERTEX_ACCESS_TOKEN`.
2. Disable `X-Forwarded-For` proxy hop parsing (`GATEWAY_TRUSTED_PROXY_HOPS=0`) to revert `derivePreAuthRateLimitKey` to `req.socket.remoteAddress`.

```bash
gcloud run services update ecc-llm-gateway \
  --update-env-vars="VERTEX_AUTH_MODE=static,VERTEX_ACCESS_TOKEN=<SHORT_LIVED_TOKEN>,GATEWAY_TRUSTED_PROXY_HOPS=0" \
  --region="${REGION}" \
  --project="${PROJECT_ID}"
```

---

## 9. Deploying via GitHub Actions (Keyless Workload Identity Federation)

After running the one-time GCP bootstrap script (`deploy/gcp/bootstrap.sh`) to provision Workload Identity Federation, Artifact Registry, External ALB, Cloud Armor, and the BigQuery sink, all subsequent image builds, Cloud Run deployments, health checks, and traffic rollbacks can run from [`.github/workflows/deploy-gateway-gcp.yml`](../../.github/workflows/deploy-gateway-gcp.yml):

1. **Run the one-time bootstrap (preview first with `DRY_RUN=true`):**

   ```bash
   PROJECT_ID="<PROJECT_ID>" \
   GITHUB_REPO="<owner/repo>" \
   GATEWAY_DOMAIN="<GATEWAY_DOMAIN>" \
   DRY_RUN=true \
   bash deploy/gcp/bootstrap.sh
   ```

2. **Configure GitHub Environment variables** (Settings → Environments → `production`):
   - `GCP_PROJECT_ID`
   - `GCP_REGION` (default: `us-east5`)
   - `GCP_WORKLOAD_IDENTITY_PROVIDER` (printed by `bootstrap.sh`)
   - `GCP_DEPLOYER_SERVICE_ACCOUNT` (`ecc-gateway-deployer@<PROJECT_ID>.iam.gserviceaccount.com`)
   - `GATEWAY_ALLOWED_REPOS` (comma-separated `owner/repo` allowlist for GitHub OIDC callers)
   - `GATEWAY_DOMAIN` (HTTPS hostname fronted by External ALB)

3. **Run the workflow** from GitHub Actions → **Deploy Gateway (GCP Cloud Run)** → **Run workflow**:
   - Leave `dry_run: true` first to verify Docker build + manifest rendering without mutating GCP.
   - Set `dry_run: false` with `action: deploy` to push an immutable `@sha256:` image, deploy to Cloud Run, and run `/healthz`, `/readyz`, and unauthenticated `401` checks.
   - Set `action: rollback` with `rollback_revision: <PREVIOUS_REVISION>` and `dry_run: false` to shift 100% traffic back to a prior revision.
