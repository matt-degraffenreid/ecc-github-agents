import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertSafeGatewayUrl,
  BudgetExceededError,
  CliError,
  fetchGitHubOidcToken,
  GatewayClient,
  GatewayHttpError,
  loadCliEnvConfig,
} from "../dist/index.js";
import {
  makeGatewayResponse,
  makeSyntheticAnthropicKey,
  startStubHttpServer,
} from "./helpers/stub-server.ts";

describe("loadCliEnvConfig — W1-S2 §7.1 env contract", () => {
  it("applies defaults and maps haiku/sonnet/opus tier aliases", () => {
    const defaults = loadCliEnvConfig({});
    assert.equal(defaults.maxBudgetUsd, 2.5);
    assert.equal(defaults.maxTurns, 25);
    assert.equal(defaults.contextGateMode, "enforce");
    assert.equal(defaults.refuteMinConfidence, 0.8);
    assert.match(defaults.runId, /^local-\d+$/);
    assert.equal(defaults.modelTier, undefined);

    assert.equal(loadCliEnvConfig({ ECC_MODEL_TIER: "haiku" }).modelTier, "fast");
    assert.equal(
      loadCliEnvConfig({ ECC_MODEL_TIER: "sonnet" }).modelTier,
      "standard",
    );
    assert.equal(
      loadCliEnvConfig({ ECC_MODEL_TIER: "opus" }).modelTier,
      "reasoning",
    );

    const fallbacks = loadCliEnvConfig({
      ECC_RUN_ID: "",
      ECC_ALLOWED_TOOLS: "",
      ECC_ASSETS_DIR: "",
      ECC_DIMENSION_KEY: "security",
      ECC_DIMENSION_LABEL: "",
    });
    assert.match(fallbacks.runId, /^local-\d+$/);
    assert.equal(fallbacks.allowedTools, undefined);
    assert.equal(fallbacks.assetsDir, undefined);
    assert.equal(fallbacks.dimensionLabel, "security");
  });

  it("fails closed on empty/invalid strict env vars", () => {
    assert.throws(
      () => loadCliEnvConfig({ ECC_MODEL_TIER: "" }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_TIER",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_MAX_BUDGET_USD: "" }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_BUDGET",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_MAX_BUDGET_USD: "-1" }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_BUDGET",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_MAX_TURNS: "" }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_MAX_TURNS",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_MAX_TURNS: "101" }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_MAX_TURNS",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_CONTEXT_GATE_MODE: "" }),
      (err: unknown) =>
        err instanceof CliError && err.code === "INVALID_CONTEXT_MODE",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_AGENT: "" }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_AGENT",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_REFUTE_MIN_CONFIDENCE: "" }),
      (err: unknown) =>
        err instanceof CliError && err.code === "INVALID_CONFIDENCE",
    );
    assert.throws(
      () => loadCliEnvConfig({ ECC_REFUTE_MIN_CONFIDENCE: "0.49" }),
      (err: unknown) =>
        err instanceof CliError && err.code === "INVALID_CONFIDENCE",
    );
  });
});

describe("GatewayClient — transport, OIDC auth, retries & 402 handling", () => {
  it("enforces HTTPS for non-loopback hosts and allows loopback HTTP", () => {
    assert.equal(
      assertSafeGatewayUrl("https://gateway.example.com").hostname,
      "gateway.example.com",
    );
    assert.equal(
      assertSafeGatewayUrl("http://127.0.0.1:8787").hostname,
      "127.0.0.1",
    );
    assert.equal(
      assertSafeGatewayUrl("http://localhost:8787").hostname,
      "localhost",
    );
    assert.equal(assertSafeGatewayUrl("http://[::1]:8787").hostname, "[::1]");

    assert.throws(
      () => assertSafeGatewayUrl("http://example.com"),
      (err: unknown) =>
        err instanceof CliError && err.code === "INSECURE_GATEWAY_URL",
    );
    assert.throws(
      () => assertSafeGatewayUrl("ftp://127.0.0.1/v1"),
      (err: unknown) =>
        err instanceof CliError && err.code === "INSECURE_GATEWAY_URL",
    );
    assert.throws(
      () => assertSafeGatewayUrl("not-a-url"),
      (err: unknown) =>
        err instanceof CliError && err.code === "INSECURE_GATEWAY_URL",
    );
  });

  it("never accepts raw provider API keys when OIDC token is absent", async () => {
    const client = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      env: {
        ANTHROPIC_API_KEY: makeSyntheticAnthropicKey(),
      },
    });
    await assert.rejects(
      () => client.resolveAuthToken(),
      (err: unknown) =>
        err instanceof CliError && err.code === "MISSING_AUTH_TOKEN",
    );
  });

  it("allows ECC_DEV_LOOPBACK_TOKEN locally on loopback but rejects under GITHUB_ACTIONS=true or non-loopback", async () => {
    const devToken = "dev-loopback-token-0123456789abcdef012345";
    const localClient = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      env: { ECC_DEV_LOOPBACK_TOKEN: devToken },
    });
    assert.equal(await localClient.resolveAuthToken(), devToken);

    const ciClient = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      env: {
        ECC_DEV_LOOPBACK_TOKEN: devToken,
        GITHUB_ACTIONS: "true",
      },
    });
    await assert.rejects(
      () => ciClient.resolveAuthToken(),
      (err: unknown) =>
        err instanceof CliError && err.code === "UNSAFE_DEV_LOOPBACK_TOKEN",
    );

    const remoteClient = new GatewayClient({
      baseUrl: "https://gateway.example.com",
      env: { ECC_DEV_LOOPBACK_TOKEN: devToken },
    });
    await assert.rejects(
      () => remoteClient.resolveAuthToken(),
      (err: unknown) =>
        err instanceof CliError && err.code === "UNSAFE_DEV_LOOPBACK_TOKEN",
    );
  });

  it("fetches GitHub Actions OIDC token via ACTIONS_ID_TOKEN_REQUEST_URL and sends Bearer header", async () => {
    const server = await startStubHttpServer((req, bodyText) => {
      if (req.url?.startsWith("/oidc")) {
        assert.equal(req.headers.authorization, "Bearer req-oidc-secret");
        assert.match(req.url, /audience=ecc-llm-gateway/);
        return { status: 200, body: { value: "minted-oidc-jwt-token" } };
      }
      assert.equal(req.headers.authorization, "Bearer minted-oidc-jwt-token");
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      return { status: 200, body: makeGatewayResponse(parsed, '{"ok":true}') };
    });

    try {
      const client = new GatewayClient({
        baseUrl: server.url,
        env: {
          ACTIONS_ID_TOKEN_REQUEST_URL: `${server.url}/oidc?api-version=2.0`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req-oidc-secret",
        },
      });
      const res = await client.complete({
        runId: "run-oidc-1",
        agent: "planner",
        tier: "standard",
        maxBudgetUsd: 1.5,
        messages: [{ role: "user", content: "hello" }],
      });
      assert.equal(res.content, '{"ok":true}');
      assert.equal(server.calls.length, 2);
    } finally {
      await server.close();
    }
  });

  it("handles OIDC endpoint errors cleanly", async () => {
    const server = await startStubHttpServer((req) => {
      if (req.url?.includes("bad-json")) {
        return { status: 200, body: "not-json" };
      }
      if (req.url?.includes("empty")) {
        return { status: 200, body: { value: "" } };
      }
      return { status: 500, body: { error: "fail" } };
    });

    try {
      await assert.rejects(
        () => fetchGitHubOidcToken(`${server.url}/err`, "tok"),
        (err: unknown) => err instanceof CliError && err.code === "OIDC_TOKEN_ERROR",
      );
      await assert.rejects(
        () => fetchGitHubOidcToken(`${server.url}/bad-json`, "tok"),
        (err: unknown) => err instanceof CliError && err.code === "OIDC_TOKEN_ERROR",
      );
      await assert.rejects(
        () => fetchGitHubOidcToken(`${server.url}/empty`, "tok"),
        (err: unknown) => err instanceof CliError && err.code === "OIDC_TOKEN_ERROR",
      );
    } finally {
      await server.close();
    }
  });

  it("retries transient 502 responses and does not retry 402 or 401", async () => {
    let attempts = 0;
    const server = await startStubHttpServer((_req, bodyText) => {
      attempts += 1;
      const parsed = JSON.parse(bodyText) as {
        runId: string;
        agent: string;
        tier: "standard";
      };
      if (parsed.agent === "retry-agent" && attempts < 2) {
        return { status: 502, body: { error: "UPSTREAM_TEMP" } };
      }
      if (parsed.agent === "budget-agent") {
        return {
          status: 402,
          body: { error: "BUDGET_EXCEEDED", message: "Cap hit", costUsd: 1.25 },
        };
      }
      if (parsed.agent === "unauth-agent") {
        return {
          status: 401,
          body: { error: "UNAUTHORIZED", message: "Bad token" },
        };
      }
      if (parsed.agent === "bad-schema-agent") {
        return { status: 200, body: { invalid: true } };
      }
      return { status: 200, body: makeGatewayResponse(parsed, "recovered") };
    });

    try {
      const client = new GatewayClient({
        baseUrl: server.url,
        token: "valid-token",
        maxRetries: 2,
        retryDelayMs: 10,
      });

      const ok = await client.complete({
        runId: "r1",
        agent: "retry-agent",
        tier: "standard",
        maxBudgetUsd: 2.0,
        messages: [{ role: "user", content: "hi" }],
      });
      assert.equal(ok.content, "recovered");
      assert.equal(attempts, 2);

      const callsBefore402 = server.calls.length;
      await assert.rejects(
        () =>
          client.complete({
            runId: "r2",
            agent: "budget-agent",
            tier: "standard",
            maxBudgetUsd: 2.0,
            messages: [{ role: "user", content: "hi" }],
          }),
        (err: unknown) =>
          err instanceof BudgetExceededError &&
          err.status === 402 &&
          err.partialCostUsd === 1.25,
      );
      assert.equal(server.calls.length, callsBefore402 + 1);

      const callsBefore401 = server.calls.length;
      await assert.rejects(
        () =>
          client.complete({
            runId: "r3",
            agent: "unauth-agent",
            tier: "standard",
            maxBudgetUsd: 2.0,
            messages: [{ role: "user", content: "hi" }],
          }),
        (err: unknown) => err instanceof GatewayHttpError && err.status === 401,
      );
      assert.equal(server.calls.length, callsBefore401 + 1);

      await assert.rejects(
        () =>
          client.complete({
            runId: "r4",
            agent: "bad-schema-agent",
            tier: "standard",
            maxBudgetUsd: 2.0,
            messages: [{ role: "user", content: "hi" }],
          }),
        (err: unknown) =>
          err instanceof GatewayHttpError &&
          err.code === "INVALID_GATEWAY_RESPONSE",
      );
    } finally {
      await server.close();
    }
  });

  it("handles empty tokens, network errors, and retry exhaustion", async () => {
    const emptyExplicit = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "   ",
    });
    await assert.rejects(
      () => emptyExplicit.resolveAuthToken(),
      (err: unknown) =>
        err instanceof CliError && err.code === "MISSING_AUTH_TOKEN",
    );

    const emptyEnv = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      env: { LLM_GATEWAY_OIDC_TOKEN: "" },
    });
    await assert.rejects(
      () => emptyEnv.resolveAuthToken(),
      (err: unknown) =>
        err instanceof CliError && err.code === "MISSING_AUTH_TOKEN",
    );

    const failingNet = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "tok",
      maxRetries: 1,
      retryDelayMs: 10,
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await assert.rejects(
      () =>
        failingNet.complete({
          runId: "r-net",
          agent: "planner",
          tier: "fast",
          maxBudgetUsd: 1,
          messages: [{ role: "user", content: "hi" }],
        }),
      (err: unknown) =>
        err instanceof GatewayHttpError && err.code === "GATEWAY_NETWORK_ERROR",
    );

    const always503 = new GatewayClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "tok",
      maxRetries: 1,
      retryDelayMs: 10,
      fetchImpl: async () => new Response("down", { status: 503 }),
    });
    await assert.rejects(
      () =>
        always503.complete({
          runId: "r-503",
          agent: "planner",
          tier: "fast",
          maxBudgetUsd: 1,
          messages: [{ role: "user", content: "hi" }],
        }),
      (err: unknown) =>
        err instanceof GatewayHttpError && err.status === 503,
    );
  });
});
