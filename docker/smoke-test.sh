#!/usr/bin/env bash
set -euo pipefail

# Deterministic non-root `:ro` OCI container verification (`W2-S1`)
# Builds `ecc-ci-runner:local` and `ecc-llm-gateway:local`, enforces static
# Dockerfile/compose/.dockerignore hardening invariants, and verifies live
# read-only, dropped-capability container execution with guaranteed cleanup.

DRY_RUN=false
for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=true
      ;;
    -h|--help)
      echo "Usage: bash docker/smoke-test.sh [--dry-run]"
      exit 0
      ;;
    *)
      echo "SMOKE_ERROR: unknown argument '${arg}'" >&2
      exit 2
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"
CI_DOCKERFILE="${REPO_ROOT}/docker/Dockerfile.ecc-ci"
GW_DOCKERFILE="${REPO_ROOT}/docker/Dockerfile.ecc-gateway"
COMPOSE_FILE="${REPO_ROOT}/docker/docker-compose.local.yml"
DOCKERIGNORE_FILE="${REPO_ROOT}/.dockerignore"

GW_CONTAINER="ecc-smoke-gw-$$-${RANDOM}"
CREATED_GW=false

cleanup() {
  if [[ "${CREATED_GW}" == "true" ]]; then
    docker rm -f "${GW_CONTAINER}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

fail() {
  echo "SMOKE_FAIL: $1" >&2
  exit 1
}

assert_grep() {
  local pattern="$1"
  local file="$2"
  local desc="$3"
  grep -Eq -- "${pattern}" "${file}" || fail "${desc} (file=${file})"
}

assert_not_grep() {
  local pattern="$1"
  local file="$2"
  local desc="$3"
  if grep -Eq -- "${pattern}" "${file}"; then
    fail "${desc} (file=${file})"
  fi
}

echo "[1/6] Running static Dockerfile, Compose & .dockerignore hardening checks..."

[[ -f "${DOCKERIGNORE_FILE}" ]] || fail "missing .dockerignore"
for entry in '^\.git$' '^\.env\*$' '^\*\.pem$' '^\*\.key$' '^node_modules$' '^coverage$' '^\.ecc-ledger$' '^docs/spec$'; do
  assert_grep "${entry}" "${DOCKERIGNORE_FILE}" ".dockerignore must exclude ${entry}"
done

for df in "${CI_DOCKERFILE}" "${GW_DOCKERFILE}"; do
  [[ -f "${df}" ]] || fail "missing ${df}"
  stage_count="$(grep -Ec '^FROM[[:space:]].*[[:space:]]AS[[:space:]]' "${df}")"
  [[ "${stage_count}" -ge 2 ]] || fail "${df} must use multi-stage build (stages=${stage_count})"
  assert_grep 'npm ci --ignore-scripts' "${df}" "${df} must run npm ci --ignore-scripts"
  assert_grep '^USER 10001:10001$' "${df}" "${df} must run as USER 10001:10001"
  assert_grep '^ENTRYPOINT \["node",' "${df}" "${df} must use exec-form Node ENTRYPOINT"
  assert_grep 'org\.opencontainers\.image\.licenses="Apache-2\.0"' "${df}" "${df} must include Apache-2.0 OCI label"
  assert_not_grep 'apt-get install[^&|;]*\b(curl|wget|sudo|python3|gcc|make)\b' "${df}" "${df} must not install forbidden tools"
done

assert_grep 'ecc-universal' "${CI_DOCKERFILE}" "Dockerfile.ecc-ci must bundle ecc-universal assets"
assert_grep 'ECC_ASSETS_DIR=/opt/ecc-assets' "${CI_DOCKERFILE}" "Dockerfile.ecc-ci must set ECC_ASSETS_DIR=/opt/ecc-assets"
assert_not_grep 'apt-get install' "${GW_DOCKERFILE}" "Dockerfile.ecc-gateway must not install apt packages (including git/curl)"
assert_grep '^HEALTHCHECK ' "${GW_DOCKERFILE}" "Dockerfile.ecc-gateway must define HEALTHCHECK"
assert_grep "fetch\\('http://127\\.0\\.0\\.1:'" "${GW_DOCKERFILE}" "Dockerfile.ecc-gateway HEALTHCHECK must probe loopback via Node fetch"

[[ -f "${COMPOSE_FILE}" ]] || fail "missing docker/docker-compose.local.yml"
assert_grep '"127\.0\.0\.1:8787:8787"' "${COMPOSE_FILE}" "compose must bind strictly to 127.0.0.1:8787:8787"
assert_grep 'read_only:[[:space:]]*true' "${COMPOSE_FILE}" "compose must set read_only: true"
assert_grep 'no-new-privileges:true' "${COMPOSE_FILE}" "compose must enforce no-new-privileges:true"
assert_grep 'GATEWAY_AUTH_MODE:[[:space:]]*"?oidc"?' "${COMPOSE_FILE}" "compose must use oidc auth mode"
assert_grep '\$\{GATEWAY_ALLOWED_REPOS:\?' "${COMPOSE_FILE}" "compose must require GATEWAY_ALLOWED_REPOS"
assert_not_grep 'GATEWAY_DEV_TOKEN:[[:space:]]*[^$#]' "${COMPOSE_FILE}" "compose must not contain hardcoded dev token"

if [[ "${DRY_RUN}" == "true" ]]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "DOCKER_DAEMON_UNAVAILABLE: skipping live image build and runtime probes (--dry-run)"
  else
    echo "DOCKER_SMOKE_DRY_RUN_PASS: static checks passed (live daemon checks skipped via --dry-run)"
  fi
  exit 0
fi

command -v docker >/dev/null 2>&1 || fail "docker CLI not found"
docker info >/dev/null 2>&1 || fail "Docker daemon unavailable (pass --dry-run for static-only checks)"

echo "[2/6] Validating docker-compose.local.yml fail-closed and configured modes..."
if env -u GATEWAY_ALLOWED_REPOS docker compose -f "${COMPOSE_FILE}" config >/dev/null 2>&1; then
  fail "docker compose config must fail closed when GATEWAY_ALLOWED_REPOS is unset"
fi
GATEWAY_ALLOWED_REPOS="example/smoke" docker compose -f "${COMPOSE_FILE}" config >/dev/null \
  || fail "docker compose config failed when GATEWAY_ALLOWED_REPOS is set"

echo "[3/6] Building ecc-ci-runner:local and ecc-llm-gateway:local..."
docker build -f "${CI_DOCKERFILE}" -t ecc-ci-runner:local "${REPO_ROOT}"
docker build -f "${GW_DOCKERFILE}" -t ecc-llm-gateway:local "${REPO_ROOT}"

echo "[4/6] Verifying ecc-ci-runner:local non-root UID, assets, :ro static-gates, and arbitrary host UID..."
CI_UID="$(docker run --rm --label ecc.smoke=true --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --entrypoint id ecc-ci-runner:local -u)"
[[ "${CI_UID}" == "10001" ]] || fail "ecc-ci-runner expected UID 10001, got '${CI_UID}'"

docker run --rm --label ecc.smoke=true --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --entrypoint /bin/sh ecc-ci-runner:local -c '
  set -eu
  for bin in curl wget sudo python3 gcc make; do
    if command -v "${bin}" >/dev/null 2>&1; then
      echo "FORBIDDEN_BINARY_PRESENT:${bin}" >&2
      exit 1
    fi
  done
  for dir in agents skills rules hooks manifests schemas; do
    test -d "${ECC_ASSETS_DIR}/${dir}"
  done
  test -n "$(ls -A "${ECC_ASSETS_DIR}/agents")"
  test -n "$(ls -A "${ECC_ASSETS_DIR}/skills")"
  test -n "$(ls -A "${ECC_ASSETS_DIR}/rules")"
  test -n "$(ls -A "${ECC_ASSETS_DIR}/manifests")"
' || fail "ecc-ci-runner binary/asset invariants failed"

set +e
docker run --rm --label ecc.smoke=true --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true ecc-ci-runner:local >/dev/null 2>&1
ZERO_ARG_EXIT=$?
set -e
[[ "${ZERO_ARG_EXIT}" -eq 2 ]] || fail "ecc-ci-runner zero-arg invocation expected exit 2, got ${ZERO_ARG_EXIT}"

docker run --rm \
  --label ecc.smoke=true \
  --network=none \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -v "${REPO_ROOT}:/workspace:ro" \
  ecc-ci-runner:local static-gates --repo /workspace \
  || fail "ecc-ci-runner static-gates failed under UID 10001 :ro constraints"

HOST_UID="$(id -u)"
HOST_GID="$(id -g)"
docker run --rm \
  --label ecc.smoke=true \
  --network=none \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --user "${HOST_UID}:${HOST_GID}" \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -v "${REPO_ROOT}:/workspace:ro" \
  ecc-ci-runner:local static-gates --repo /workspace \
  || fail "ecc-ci-runner static-gates failed under arbitrary host UID ${HOST_UID}:${HOST_GID}"

if docker run --rm --label ecc.smoke=true --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --entrypoint /bin/sh ecc-ci-runner:local -c 'touch /app/tamper' >/dev/null 2>&1; then
  fail "ecc-ci-runner allowed writing to /app under --read-only"
fi

echo "[5/6] Verifying ecc-llm-gateway:local non-root UID, :ro loopback /healthz, /readyz, and 401 gate..."
GW_UID="$(docker run --rm --label ecc.smoke=true --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --entrypoint id ecc-llm-gateway:local -u)"
[[ "${GW_UID}" == "10001" ]] || fail "ecc-llm-gateway expected UID 10001, got '${GW_UID}'"

docker run --rm --label ecc.smoke=true --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --entrypoint /bin/sh ecc-llm-gateway:local -c '
  set -eu
  for bin in git curl wget sudo python3 gcc make; do
    if command -v "${bin}" >/dev/null 2>&1; then
      echo "FORBIDDEN_BINARY_PRESENT:${bin}" >&2
      exit 1
    fi
  done
' || fail "ecc-llm-gateway binary minimization check failed"

CREATED_GW=true
docker run -d \
  --name "${GW_CONTAINER}" \
  --label ecc.smoke=true \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --tmpfs /var/lib/ecc-ledger:rw,noexec,nosuid,size=16m,uid=10001,gid=10001 \
  -p 127.0.0.1:0:8787 \
  -e GATEWAY_HOST=0.0.0.0 \
  -e GATEWAY_AUTH_MODE=oidc \
  -e GATEWAY_ALLOWED_REPOS=example/smoke \
  -e GATEWAY_PROVIDER=mock \
  ecc-llm-gateway:local >/dev/null

PORT_MAPPING="$(docker port "${GW_CONTAINER}" 8787/tcp | head -n 1)"
[[ "${PORT_MAPPING}" == 127.0.0.1:* ]] || fail "gateway port mapping not bound to 127.0.0.1: '${PORT_MAPPING}'"
HOST_PORT="${PORT_MAPPING##*:}"

GATEWAY_BASE_URL="http://127.0.0.1:${HOST_PORT}" node --input-type=module - <<'EOF'
const baseUrl = process.env.GATEWAY_BASE_URL;
const deadline = Date.now() + 15_000;

let healthy = false;
let lastErr = "timeout";
while (Date.now() < deadline) {
  try {
    const res = await fetch(`${baseUrl}/healthz`);
    if (res.status === 200) {
      const body = await res.json();
      if (body.status === "ok" && body.provider === "mock" && body.authMode === "oidc") {
        healthy = true;
        break;
      }
      lastErr = `unexpected /healthz body: ${JSON.stringify(body)}`;
    } else {
      lastErr = `/healthz returned HTTP ${res.status}`;
    }
  } catch (err) {
    lastErr = err instanceof Error ? err.message : String(err);
  }
  await new Promise((r) => setTimeout(r, 250));
}

if (!healthy) {
  throw new Error(`GATEWAY_HEALTHZ_FAILED: ${lastErr}`);
}

const readyRes = await fetch(`${baseUrl}/readyz`);
if (readyRes.status !== 200) {
  throw new Error(`GATEWAY_READYZ_FAILED: status=${readyRes.status} body=${await readyRes.text()}`);
}
const readyBody = await readyRes.json();
if (readyBody.status !== "ready") {
  throw new Error(`GATEWAY_READYZ_UNEXPECTED: ${JSON.stringify(readyBody)}`);
}

const unauthRes = await fetch(`${baseUrl}/v1/complete`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({}),
});
if (unauthRes.status !== 401) {
  throw new Error(`GATEWAY_UNAUTH_EXPECTED_401: got=${unauthRes.status}`);
}
EOF

echo "[6/6] Verifying in-container HEALTHCHECK probe and graceful SIGTERM drain..."
docker exec "${GW_CONTAINER}" node -e "const p=process.env.GATEWAY_PORT||8787;fetch('http://127.0.0.1:'+p+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
  || fail "in-container HEALTHCHECK command failed"

docker stop -t 10 "${GW_CONTAINER}" >/dev/null
GW_EXIT="$(docker inspect -f '{{.State.ExitCode}}' "${GW_CONTAINER}")"
[[ "${GW_EXIT}" == "0" ]] || fail "ecc-llm-gateway graceful SIGTERM expected exit 0, got ${GW_EXIT}"

docker rm -f "${GW_CONTAINER}" >/dev/null
CREATED_GW=false

echo "DOCKER_SMOKE_PASS"
