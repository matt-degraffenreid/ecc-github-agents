import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import {
  DEFAULT_GCP_METADATA_TOKEN_URL,
  GatewayConfigError,
  loadGatewayConfig,
} from "../dist/index.js";

function baseOidcEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    GATEWAY_HOST: "127.0.0.1",
    GATEWAY_PORT: "0",
    GATEWAY_AUTH_MODE: "oidc",
    GATEWAY_ALLOWED_REPOS: "example-org/repo-a,example-org/repo-b",
    GATEWAY_PROVIDER: "mock",
    ...overrides,
  };
}

function makeSyntheticToken(prefix: string, len = 36): string {
  return [prefix, "A".repeat(len)].join("");
}

describe("loadGatewayConfig fail-closed validation", () => {
  it("loads valid defaults for oidc + mock", () => {
    const cfg = loadGatewayConfig(baseOidcEnv());
    assert.equal(cfg.host, "127.0.0.1");
    assert.equal(cfg.port, 0);
    assert.equal(cfg.authMode, "oidc");
    assert.equal(cfg.oidcAudience, "ecc-llm-gateway");
    assert.equal(cfg.oidcClockToleranceSeconds, 30);
    assert.deepEqual(cfg.allowedRepos, [
      "example-org/repo-a",
      "example-org/repo-b",
    ]);
    assert.deepEqual(cfg.allowedWorkflows, []);
    assert.equal(cfg.dailyUsdCap, 250);
    assert.equal(cfg.prUsdCap, 12);
    assert.equal(cfg.rpmLimit, 120);
    assert.equal(cfg.maxBodyBytes, 524_288);
    assert.equal(cfg.ledgerMaxBytes, 52_428_800);
    assert.equal(cfg.promptCacheEnabled, true);
  });

  it("fails closed when GATEWAY_ALLOWED_REPOS is missing, empty, or malformed in oidc mode", () => {
    for (const bad of [undefined, "", "   ", "not-a-repo"]) {
      assert.throws(
        () => loadGatewayConfig(baseOidcEnv({ GATEWAY_ALLOWED_REPOS: bad })),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "MISSING_REPO_ALLOWLIST",
      );
    }
  });

  it("rejects empty or whitespace-only GATEWAY_ALLOWED_WORKFLOWS fail-closed", () => {
    for (const bad of ["", "   ", " , , "]) {
      assert.throws(
        () => loadGatewayConfig(baseOidcEnv({ GATEWAY_ALLOWED_WORKFLOWS: bad })),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "INVALID_WORKFLOW_ALLOWLIST",
      );
    }

    const ok = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_ALLOWED_WORKFLOWS:
          "example-org/repo-a/.github/workflows/plan.yml@",
      }),
    );
    assert.deepEqual(ok.allowedWorkflows, [
      "example-org/repo-a/.github/workflows/plan.yml@",
    ]);
  });

  it("rejects non-HTTPS OIDC issuer/JWKS URLs except loopback", () => {
    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({ GATEWAY_OIDC_ISSUER: "http://issuer.example.com" }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError && err.code === "INSECURE_OIDC_URL",
    );

    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({
            GATEWAY_OIDC_JWKS_URL: "http://jwks.example.com/.well-known/jwks",
          }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError && err.code === "INSECURE_OIDC_URL",
    );

    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({ GATEWAY_OIDC_JWKS_URL: "not-a-valid-url" }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError && err.code === "INSECURE_OIDC_URL",
    );

    const loopback = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_OIDC_ISSUER: "http://127.0.0.1:9999/",
        GATEWAY_OIDC_JWKS_URL: "http://localhost:9999/.well-known/jwks",
      }),
    );
    assert.equal(loopback.oidcIssuer, "http://127.0.0.1:9999");
    assert.equal(loopback.oidcJwksUrl, "http://localhost:9999/.well-known/jwks");
  });

  it("rejects empty OIDC issuer/JWKS/audience and clockTolerance > 30s", () => {
    for (const key of [
      "GATEWAY_OIDC_ISSUER",
      "GATEWAY_OIDC_JWKS_URL",
      "GATEWAY_OIDC_AUDIENCE",
    ]) {
      assert.throws(
        () => loadGatewayConfig(baseOidcEnv({ [key]: "" })),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "INVALID_OIDC_CONFIG",
      );
    }

    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({ GATEWAY_OIDC_CLOCK_TOLERANCE_SECONDS: "31" }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError && err.code === "INVALID_OIDC_CONFIG",
    );
  });

  it("blocks dev-loopback under GITHUB_ACTIONS=true, NODE_ENV=production, non-loopback host, or weak token", () => {
    const validDevToken = crypto.randomBytes(24).toString("hex");
    const validDevEnv = {
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: validDevToken,
      GATEWAY_PROVIDER: "mock",
    };

    const ok = loadGatewayConfig(validDevEnv);
    assert.equal(ok.authMode, "dev-loopback");
    assert.equal(ok.devToken, validDevToken);

    const unsafeVariants: Array<Record<string, string | undefined>> = [
      { ...validDevEnv, GITHUB_ACTIONS: "true" },
      { ...validDevEnv, NODE_ENV: "production" },
      { ...validDevEnv, GATEWAY_HOST: "0.0.0.0" },
      { ...validDevEnv, GATEWAY_HOST: "10.0.0.5" },
      { ...validDevEnv, GATEWAY_DEV_TOKEN: undefined },
      { ...validDevEnv, GATEWAY_DEV_TOKEN: "short-token" },
    ];

    for (const env of unsafeVariants) {
      assert.throws(
        () => loadGatewayConfig(env),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "UNSAFE_DEV_LOOPBACK",
      );
    }
  });

  it("fails closed on empty/invalid host, port, auth mode, provider, caps, RPM, and ledger path", () => {
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [{ GATEWAY_HOST: "" }, "INVALID_HOST"],
      [{ GATEWAY_PORT: "" }, "INVALID_PORT"],
      [{ GATEWAY_PORT: "70000" }, "INVALID_PORT"],
      [{ GATEWAY_AUTH_MODE: "" }, "INVALID_AUTH_MODE"],
      [{ GATEWAY_AUTH_MODE: "basic" }, "INVALID_AUTH_MODE"],
      [{ GATEWAY_PROVIDER: "" }, "INVALID_PROVIDER"],
      [{ GATEWAY_PROVIDER: "unknown" }, "INVALID_PROVIDER"],
      [{ GATEWAY_DAILY_USD_CAP: "" }, "INVALID_CAP"],
      [{ GATEWAY_DAILY_USD_CAP: "0" }, "INVALID_CAP"],
      [{ GATEWAY_PR_USD_CAP: "-1" }, "INVALID_CAP"],
      [{ GATEWAY_MAX_STEP_USD: "" }, "INVALID_CAP"],
      [{ GATEWAY_LEDGER_PATH: "" }, "INVALID_LEDGER_PATH"],
      [{ GATEWAY_LEDGER_MAX_BYTES: "10" }, "INVALID_LEDGER_MAX_BYTES"],
      [{ GATEWAY_RPM_LIMIT: "0" }, "INVALID_RPM"],
      [{ GATEWAY_MAX_BODY_BYTES: "100" }, "INVALID_MAX_BODY_BYTES"],
      [{ GATEWAY_UPSTREAM_TIMEOUT_MS: "10" }, "INVALID_TIMEOUT"],
    ];

    for (const [overrides, expectedCode] of cases) {
      assert.throws(
        () => loadGatewayConfig(baseOidcEnv(overrides)),
        (err: unknown) =>
          err instanceof GatewayConfigError && err.code === expectedCode,
      );
    }
  });

  it("enforces required credentials for every non-mock provider and isolates ECC_MOCK_CAPTURE_PATH to mock", () => {
    assert.throws(
      () => loadGatewayConfig(baseOidcEnv({ GATEWAY_PROVIDER: "anthropic" })),
      (err: unknown) =>
        err instanceof GatewayConfigError &&
        err.code === "MISSING_PROVIDER_CREDENTIAL",
    );

    const antCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: makeSyntheticToken("test-ant-"),
        ECC_MOCK_CAPTURE_PATH: "/tmp/should-be-ignored.jsonl",
        GATEWAY_PROMPT_CACHE_ENABLED: "false",
      }),
    );
    assert.equal(antCfg.mockCapturePath, undefined);
    assert.equal(antCfg.promptCacheEnabled, false);

    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({
            GATEWAY_PROVIDER: "anthropic",
            ANTHROPIC_API_KEY: makeSyntheticToken("test-ant-"),
            ANTHROPIC_BASE_URL: "http://api.example.com",
          }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError &&
        err.code === "INSECURE_PROVIDER_URL",
    );

    for (const prov of [
      "openai-compatible",
      "vertex-anthropic",
      "bedrock-anthropic",
    ]) {
      assert.throws(
        () => loadGatewayConfig(baseOidcEnv({ GATEWAY_PROVIDER: prov })),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "MISSING_PROVIDER_CREDENTIAL",
      );
    }

    const mockCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "mock",
        ECC_MOCK_SCENARIO: "",
        ECC_MOCK_CAPTURE_PATH: "/tmp/capture.jsonl",
        GATEWAY_MAX_STEP_USD: "5.5",
        GATEWAY_LOG_LEVEL: "debug",
      }),
    );
    assert.equal(mockCfg.mockScenarioPath, undefined);
    assert.equal(mockCfg.mockCapturePath, "/tmp/capture.jsonl");
    assert.equal(mockCfg.maxStepUsd, 5.5);
    assert.equal(mockCfg.logLevel, "debug");
  });
});

describe("loadGatewayConfig Cloud Run PORT, trusted proxy hops, Vertex Global, and metadata SSRF guards", () => {
  it("supports VERTEX_AUTH_MODE static (default) and metadata without VERTEX_ACCESS_TOKEN", () => {
    const staticCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_ACCESS_TOKEN: makeSyntheticToken("test-vtx-"),
      }),
    );
    assert.equal(staticCfg.vertexAuthMode, "static");
    assert.equal(staticCfg.vertexRegion, "us-east5");
    assert.equal(
      staticCfg.vertexBaseUrl,
      "https://us-east5-aiplatform.googleapis.com",
    );
    assert.equal(staticCfg.vertexMetadataUrl, DEFAULT_GCP_METADATA_TOKEN_URL);

    // Metadata mode requires VERTEX_PROJECT_ID, does not require VERTEX_ACCESS_TOKEN, and ignores it if set
    const metadataCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_ACCESS_TOKEN: makeSyntheticToken("ignored-vtx-"),
      }),
    );
    assert.equal(metadataCfg.vertexAuthMode, "metadata");
    assert.equal(metadataCfg.vertexProjectId, "demo-project");
    assert.equal(metadataCfg.vertexAccessToken, undefined);

    // Missing VERTEX_PROJECT_ID still fails closed in metadata mode
    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({
            GATEWAY_PROVIDER: "vertex-anthropic",
            VERTEX_AUTH_MODE: "metadata",
          }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError &&
        err.code === "MISSING_PROVIDER_CREDENTIAL",
    );

    // Invalid VERTEX_AUTH_MODE fails closed (EC-01)
    for (const badMode of ["", "   ", "adc", "METADATA"]) {
      assert.throws(
        () =>
          loadGatewayConfig(
            baseOidcEnv({
              GATEWAY_PROVIDER: "vertex-anthropic",
              VERTEX_AUTH_MODE: badMode,
              VERTEX_PROJECT_ID: "demo-project",
              VERTEX_ACCESS_TOKEN: makeSyntheticToken("test-vtx-"),
            }),
          ),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "INVALID_PROVIDER_CONFIG",
      );
    }
  });

  it("maps VERTEX_REGION=global to global endpoint, validates region format, and honors VERTEX_BASE_URL overrides", () => {
    const globalCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_REGION: "global",
      }),
    );
    assert.equal(globalCfg.vertexRegion, "global");
    assert.equal(globalCfg.vertexBaseUrl, "https://aiplatform.googleapis.com");

    const regionalCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_REGION: "europe-west1",
      }),
    );
    assert.equal(
      regionalCfg.vertexBaseUrl,
      "https://europe-west1-aiplatform.googleapis.com",
    );

    // Empty VERTEX_BASE_URL falls back to derived URL
    const emptyBaseCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_REGION: "global",
        VERTEX_BASE_URL: "   ",
      }),
    );
    assert.equal(emptyBaseCfg.vertexBaseUrl, "https://aiplatform.googleapis.com");

    // Explicit loopback/HTTPS override wins
    const overrideCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_REGION: "global",
        VERTEX_BASE_URL: "http://127.0.0.1:9191/",
      }),
    );
    assert.equal(overrideCfg.vertexBaseUrl, "http://127.0.0.1:9191");

    // Invalid VERTEX_REGION values fail closed
    for (const badRegion of ["", "   ", "bad_region", "US-EAST5", "global/1"]) {
      assert.throws(
        () =>
          loadGatewayConfig(
            baseOidcEnv({
              GATEWAY_PROVIDER: "vertex-anthropic",
              VERTEX_AUTH_MODE: "metadata",
              VERTEX_PROJECT_ID: "demo-project",
              VERTEX_REGION: badRegion,
            }),
          ),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "INVALID_PROVIDER_CONFIG",
      );
    }

    // Insecure VERTEX_BASE_URL fails closed
    assert.throws(
      () =>
        loadGatewayConfig(
          baseOidcEnv({
            GATEWAY_PROVIDER: "vertex-anthropic",
            VERTEX_AUTH_MODE: "metadata",
            VERTEX_PROJECT_ID: "demo-project",
            VERTEX_BASE_URL: "http://aiplatform.googleapis.com",
          }),
        ),
      (err: unknown) =>
        err instanceof GatewayConfigError &&
        err.code === "INSECURE_PROVIDER_URL",
    );
  });

  it("enforces VERTEX_METADATA_URL SSRF guard (EC-02)", () => {
    const validUrls = [
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/custom/token",
      "http://127.0.0.1:18080/computeMetadata/v1/instance/service-accounts/default/token",
      "http://localhost:18080/token",
    ];
    for (const okUrl of validUrls) {
      const cfg = loadGatewayConfig(
        baseOidcEnv({
          GATEWAY_PROVIDER: "vertex-anthropic",
          VERTEX_AUTH_MODE: "metadata",
          VERTEX_PROJECT_ID: "demo-project",
          VERTEX_METADATA_URL: okUrl,
        }),
      );
      assert.equal(cfg.vertexMetadataUrl, okUrl);
    }

    const rejectedUrls = [
      "",
      "   ",
      "not-a-url",
      "http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token",
      "https://evil.example/computeMetadata/v1/instance/service-accounts/default/token",
      "https://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      "http://metadata.google.internal/computeMetadata/v2/token",
      "http://metadata.google.internal/other",
      [
        "http://user:pass",
        "metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      ].join("@"),
      "http://user@127.0.0.1:8080/token",
    ];
    for (const badUrl of rejectedUrls) {
      assert.throws(
        () =>
          loadGatewayConfig(
            baseOidcEnv({
              GATEWAY_PROVIDER: "vertex-anthropic",
              VERTEX_AUTH_MODE: "metadata",
              VERTEX_PROJECT_ID: "demo-project",
              VERTEX_METADATA_URL: badUrl,
            }),
          ),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "INSECURE_PROVIDER_URL",
      );
    }
  });

  it("enforces GATEWAY_PORT precedence over Cloud Run PORT and validates PORT (EC-08)", () => {
    // Both unset -> default 8787
    const defaultPortCfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo-a",
      GATEWAY_PROVIDER: "mock",
    });
    assert.equal(defaultPortCfg.port, 8787);

    // GATEWAY_PORT=0 beats PORT=8080
    const gatewayWinsZero = loadGatewayConfig(
      baseOidcEnv({ GATEWAY_PORT: "0", PORT: "8080" }),
    );
    assert.equal(gatewayWinsZero.port, 0);

    // GATEWAY_PORT=9090 beats PORT=8080
    const gatewayWinsNonZero = loadGatewayConfig(
      baseOidcEnv({ GATEWAY_PORT: "9090", PORT: "8080" }),
    );
    assert.equal(gatewayWinsNonZero.port, 9090);

    // PORT honored when GATEWAY_PORT is undefined
    const portFallback = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      PORT: "8080",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo-a",
      GATEWAY_PROVIDER: "mock",
    });
    assert.equal(portFallback.port, 8080);

    // Invalid PORT values fail closed when GATEWAY_PORT is unset
    for (const badPort of ["", "   ", "0", "70000", "abc", "-1"]) {
      assert.throws(
        () =>
          loadGatewayConfig({
            GATEWAY_HOST: "127.0.0.1",
            PORT: badPort,
            GATEWAY_AUTH_MODE: "oidc",
            GATEWAY_ALLOWED_REPOS: "example-org/repo-a",
            GATEWAY_PROVIDER: "mock",
          }),
        (err: unknown) =>
          err instanceof GatewayConfigError && err.code === "INVALID_PORT",
      );
    }
  });

  it("validates GATEWAY_TRUSTED_PROXY_HOPS in [0, 10] and supports static rollback config (AC-06)", () => {
    const defaultCfg = loadGatewayConfig(baseOidcEnv());
    assert.equal(defaultCfg.trustedProxyHops, 0);

    for (const valid of ["0", "1", "2", "10"]) {
      const cfg = loadGatewayConfig(
        baseOidcEnv({ GATEWAY_TRUSTED_PROXY_HOPS: valid }),
      );
      assert.equal(cfg.trustedProxyHops, Number(valid));
    }

    for (const badHops of ["", "   ", "-1", "11", "1.5", "abc"]) {
      assert.throws(
        () =>
          loadGatewayConfig(
            baseOidcEnv({ GATEWAY_TRUSTED_PROXY_HOPS: badHops }),
          ),
        (err: unknown) =>
          err instanceof GatewayConfigError &&
          err.code === "INVALID_TRUSTED_PROXY_HOPS",
      );
    }

    // AC-06 rollback configuration: VERTEX_AUTH_MODE=static + VERTEX_ACCESS_TOKEN + GATEWAY_TRUSTED_PROXY_HOPS=0
    const rollbackCfg = loadGatewayConfig(
      baseOidcEnv({
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "static",
        VERTEX_PROJECT_ID: "demo-project",
        VERTEX_ACCESS_TOKEN: makeSyntheticToken("rollback-vtx-"),
        GATEWAY_TRUSTED_PROXY_HOPS: "0",
      }),
    );
    assert.equal(rollbackCfg.vertexAuthMode, "static");
    assert.equal(rollbackCfg.trustedProxyHops, 0);
  });
});
