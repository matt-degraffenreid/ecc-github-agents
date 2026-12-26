import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { GatewayConfigError, loadGatewayConfig } from "../dist/index.js";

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
