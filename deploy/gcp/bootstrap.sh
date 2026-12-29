#!/usr/bin/env bash
set -euo pipefail

# One-time GCP bootstrap for ecc-llm-gateway (Stage 1 Cloud Run + Vertex AI Global + GitHub WIF).
# Idempotent: checks before creating resources. Supports DRY_RUN=true to preview commands.
#
# Required environment variables:
#   PROJECT_ID       Target GCP project ID
#   GITHUB_REPO      GitHub repository in "owner/repo" format trusted by Workload Identity Federation
#   GATEWAY_DOMAIN   Custom HTTPS domain routed via External ALB (e.g., gateway.example.com)
#
# Optional environment variables:
#   REGION           GCP region for Cloud Run & Artifact Registry (default: us-east5)
#   WIF_POOL_ID      Workload Identity Pool ID (default: github-actions)
#   WIF_PROVIDER_ID  Workload Identity Provider ID (default: github-oidc)
#   DRY_RUN          Set to "true" to print commands without executing (default: false)

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID to your target GCP project ID}"
GITHUB_REPO="${GITHUB_REPO:?Set GITHUB_REPO to owner/repo (e.g., my-org/ecc-github-agents)}"
GATEWAY_DOMAIN="${GATEWAY_DOMAIN:?Set GATEWAY_DOMAIN to your gateway HTTPS hostname}"
REGION="${REGION:-us-east5}"
WIF_POOL_ID="${WIF_POOL_ID:-github-actions}"
WIF_PROVIDER_ID="${WIF_PROVIDER_ID:-github-oidc}"
DRY_RUN="${DRY_RUN:-false}"

RUNTIME_SA_NAME="ecc-llm-gateway"
DEPLOYER_SA_NAME="ecc-gateway-deployer"
RUNTIME_SA_EMAIL="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
DEPLOYER_SA_EMAIL="${DEPLOYER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

run_cmd() {
  if [[ "${DRY_RUN}" == "true" ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

echo "==> 1. Enabling required GCP APIs in ${PROJECT_ID}"
run_cmd gcloud services enable \
  run.googleapis.com \
  aiplatform.googleapis.com \
  artifactregistry.googleapis.com \
  compute.googleapis.com \
  logging.googleapis.com \
  bigquery.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  --project="${PROJECT_ID}" \
  --quiet

echo "==> 2. Creating Artifact Registry Docker repository (ecc-gateway in ${REGION})"
if [[ "${DRY_RUN}" == "true" ]] || ! gcloud artifacts repositories describe ecc-gateway --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud artifacts repositories create ecc-gateway \
    --repository-format=docker \
    --location="${REGION}" \
    --description="Immutable OCI images for ecc-llm-gateway" \
    --project="${PROJECT_ID}" \
    --quiet
fi

echo "==> 3. Creating runtime and deployer Service Accounts"
if [[ "${DRY_RUN}" == "true" ]] || ! gcloud iam service-accounts describe "${RUNTIME_SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud iam service-accounts create "${RUNTIME_SA_NAME}" \
    --display-name="ECC LLM Gateway Runtime" \
    --project="${PROJECT_ID}" \
    --quiet
fi

run_cmd gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA_EMAIL}" \
  --role="roles/aiplatform.user" \
  --condition=None \
  --quiet

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud iam service-accounts describe "${DEPLOYER_SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud iam service-accounts create "${DEPLOYER_SA_NAME}" \
    --display-name="ECC LLM Gateway GitHub Actions Deployer" \
    --project="${PROJECT_ID}" \
    --quiet
fi

for role in roles/artifactregistry.writer roles/run.admin; do
  run_cmd gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOYER_SA_EMAIL}" \
    --role="${role}" \
    --condition=None \
    --quiet
done

run_cmd gcloud iam service-accounts add-iam-policy-binding "${RUNTIME_SA_EMAIL}" \
  --member="serviceAccount:${DEPLOYER_SA_EMAIL}" \
  --role="roles/iam.serviceAccountUser" \
  --project="${PROJECT_ID}" \
  --quiet

echo "==> 4. Configuring Workload Identity Federation for GitHub repo ${GITHUB_REPO}"
if [[ "${DRY_RUN}" == "true" ]] || ! gcloud iam workload-identity-pools describe "${WIF_POOL_ID}" --location="global" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud iam workload-identity-pools create "${WIF_POOL_ID}" \
    --location="global" \
    --display-name="GitHub Actions Pool" \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud iam workload-identity-pools providers describe "${WIF_PROVIDER_ID}" --location="global" --workload-identity-pool="${WIF_POOL_ID}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud iam workload-identity-pools providers create-oidc "${WIF_PROVIDER_ID}" \
    --location="global" \
    --workload-identity-pool="${WIF_POOL_ID}" \
    --display-name="GitHub Actions OIDC" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
    --attribute-condition="assertion.repository == '${GITHUB_REPO}'" \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]]; then
  PROJECT_NUMBER="<PROJECT_NUMBER>"
else
  PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format="value(projectNumber)" --quiet)"
fi

WIF_PROVIDER_RESOURCE="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL_ID}/providers/${WIF_PROVIDER_ID}"

run_cmd gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_SA_EMAIL}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL_ID}/attribute.repository/${GITHUB_REPO}" \
  --project="${PROJECT_ID}" \
  --quiet

echo "==> 5. Provisioning External ALB, Serverless NEG, and Cloud Armor"
if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute network-endpoint-groups describe ecc-gateway-neg --region="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute network-endpoint-groups create ecc-gateway-neg \
    --region="${REGION}" \
    --network-endpoint-type=serverless \
    --cloud-run-service=ecc-llm-gateway \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute security-policies describe ecc-gateway-armor --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute security-policies create ecc-gateway-armor \
    --description="Edge WAF and IP rate limit for ecc-llm-gateway" \
    --project="${PROJECT_ID}" \
    --quiet

  run_cmd gcloud compute security-policies rules create 1000 \
    --security-policy=ecc-gateway-armor \
    --expression="true" \
    --action=throttle \
    --rate-limit-threshold-count=120 \
    --rate-limit-threshold-interval-sec=60 \
    --conform-action=allow \
    --exceed-action=deny-429 \
    --enforce-on-key=IP \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute backend-services describe ecc-gateway-backend --global --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute backend-services create ecc-gateway-backend \
    --global \
    --load-balancing-scheme=EXTERNAL_MANAGED \
    --project="${PROJECT_ID}" \
    --quiet

  run_cmd gcloud compute backend-services update ecc-gateway-backend \
    --global \
    --security-policy=ecc-gateway-armor \
    --project="${PROJECT_ID}" \
    --quiet

  run_cmd gcloud compute backend-services add-backend ecc-gateway-backend \
    --global \
    --network-endpoint-group=ecc-gateway-neg \
    --network-endpoint-group-region="${REGION}" \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute url-maps describe ecc-gateway-url-map --global --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute url-maps create ecc-gateway-url-map \
    --default-service=ecc-gateway-backend \
    --global \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute ssl-certificates describe ecc-gateway-cert --global --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute ssl-certificates create ecc-gateway-cert \
    --domains="${GATEWAY_DOMAIN}" \
    --global \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute target-https-proxies describe ecc-gateway-https-proxy --global --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute target-https-proxies create ecc-gateway-https-proxy \
    --url-map=ecc-gateway-url-map \
    --ssl-certificates=ecc-gateway-cert \
    --global \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute addresses describe ecc-gateway-ip --global --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute addresses create ecc-gateway-ip \
    --ip-version=IPV4 \
    --global \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud compute forwarding-rules describe ecc-gateway-https-rule --global --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud compute forwarding-rules create ecc-gateway-https-rule \
    --load-balancing-scheme=EXTERNAL_MANAGED \
    --address=ecc-gateway-ip \
    --target-https-proxy=ecc-gateway-https-proxy \
    --ports=443 \
    --global \
    --project="${PROJECT_ID}" \
    --quiet
fi

echo "==> 6. Configuring Cloud Logging -> BigQuery audit sink"
if [[ "${DRY_RUN}" == "true" ]] || ! bq show --project_id="${PROJECT_ID}" "${PROJECT_ID}:ecc_gateway_audit" >/dev/null 2>&1; then
  run_cmd bq --location=US mk --dataset "${PROJECT_ID}:ecc_gateway_audit"
fi

if [[ "${DRY_RUN}" == "true" ]] || ! gcloud logging sinks describe ecc-gateway-bq-sink --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud logging sinks create ecc-gateway-bq-sink \
    "bigquery.googleapis.com/projects/${PROJECT_ID}/datasets/ecc_gateway_audit" \
    --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="ecc-llm-gateway"' \
    --use-partitioned-tables \
    --project="${PROJECT_ID}" \
    --quiet
fi

if [[ "${DRY_RUN}" != "true" ]]; then
  SINK_WRITER="$(gcloud logging sinks describe ecc-gateway-bq-sink --project="${PROJECT_ID}" --format='value(writerIdentity)')"
  run_cmd gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="${SINK_WRITER}" \
    --role="roles/bigquery.dataEditor" \
    --condition=None \
    --quiet
  LB_IP="$(gcloud compute addresses describe ecc-gateway-ip --global --format='value(address)' --project="${PROJECT_ID}")"
else
  LB_IP="<RESERVED_GLOBAL_IP>"
fi

cat <<EOF

Bootstrap complete. Configure these GitHub Environment variables for .github/workflows/deploy-gateway-gcp.yml:
  GCP_PROJECT_ID                   = ${PROJECT_ID}
  GCP_REGION                       = ${REGION}
  GCP_WORKLOAD_IDENTITY_PROVIDER   = ${WIF_PROVIDER_RESOURCE}
  GCP_DEPLOYER_SERVICE_ACCOUNT     = ${DEPLOYER_SA_EMAIL}
  GATEWAY_ALLOWED_REPOS            = <owner/repo1,owner/repo2>
  GATEWAY_DOMAIN                   = ${GATEWAY_DOMAIN}

DNS A record required before managed SSL certificate activates:
  ${GATEWAY_DOMAIN} -> ${LB_IP}
EOF
