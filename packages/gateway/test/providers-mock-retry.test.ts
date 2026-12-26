import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  createProviderAdapter,
  GatewayConfigError,
  InvalidUpstreamResponseError,
  loadGatewayConfig,
  ProviderHttpError,
  UpstreamTimeoutError,
  withUpstreamRetry,
  type ProviderCompletionInput,
} from "../dist/index.js";

describe("Mock provider adapter and upstream retry policy", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-gw-mock-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const sampleInput: ProviderCompletionInput = {
    requestId: "req_test_1",
    runId: "run_1",
    agent: "code-reviewer",
    tier: "standard",
    maxTokens: 1024,
    systemPrefix: "Stable system prefix",
    messages: [{ role: "user", content: "Inspect diff" }],
    metadata: { dimension: "security", prNumber: 7 },
  };

  it("supports mock scenario directives, fault simulation, capture path, and invalid scenario rejection", async () => {
    const scenarioPath = path.join(tmpDir, "scenario.json");
    const capturePath = path.join(tmpDir, "capture.jsonl");
    fs.writeFileSync(
      scenarioPath,
      JSON.stringify({
        responses: [
          {
            matchAgent: "code-reviewer",
            matchDimension: "security",
            content: "First match",
            inputTokens: 400,
            cachedInputTokens: 100,
            outputTokens: 50,
            costUsd: 0.042,
          },
          { matchStage: "malformed-stage", malformed: true },
          { matchTier: "reasoning", status: 503, delayMs: 5 },
        ],
      }),
      "utf8",
    );

    const cfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "mock",
      ECC_MOCK_SCENARIO: scenarioPath,
      ECC_MOCK_CAPTURE_PATH: capturePath,
    });
    const adapter = createProviderAdapter(cfg);

    const out = await adapter.complete(sampleInput, new AbortController().signal);
    assert.equal(out.content, "First match");
    assert.equal(out.costUsdOverride, 0.042);

    const mode = fs.statSync(capturePath).mode & 0o777;
    assert.equal(mode, 0o600);
    const capturedLines = fs
      .readFileSync(capturePath, "utf8")
      .trim()
      .split("\n");
    assert.equal(capturedLines.length, 1);

    await assert.rejects(
      () =>
        adapter.complete(
          { ...sampleInput, agent: "malformed-stage", metadata: undefined },
          new AbortController().signal,
        ),
      (err: unknown) => err instanceof InvalidUpstreamResponseError,
    );

    await assert.rejects(
      () =>
        adapter.complete(
          { ...sampleInput, agent: "skeptic", tier: "reasoning", metadata: undefined },
          new AbortController().signal,
        ),
      (err: unknown) =>
        err instanceof ProviderHttpError &&
        err.statusCode === 503 &&
        err.retryable === true,
    );

    const fallback = await adapter.complete(
      { ...sampleInput, agent: "planner", tier: "fast", metadata: { dimension: "plan" } },
      new AbortController().signal,
    );
    assert.match(fallback.content, /agent=planner tier=fast dimension=plan/);

    const badCfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "mock",
      ECC_MOCK_SCENARIO: path.join(tmpDir, "missing.json"),
    });
    assert.throws(
      () => createProviderAdapter(badCfg),
      (err: unknown) =>
        err instanceof GatewayConfigError &&
        err.code === "INVALID_MOCK_SCENARIO",
    );
  });

  it("enforces narrow retry policy (retries 429/5xx/timeout/network; 0 retries on 400/EC-06)", async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        withUpstreamRetry(
          async () => {
            attempts += 1;
            throw new ProviderHttpError("anthropic", 400, "bad request");
          },
          { maxRetries: 3, baseDelayMs: 1, timeoutMs: 200, provider: "anthropic" },
        ),
      (err: unknown) => err instanceof ProviderHttpError && err.statusCode === 400,
    );
    assert.equal(attempts, 1);

    attempts = 0;
    await assert.rejects(
      () =>
        withUpstreamRetry(
          async () => {
            attempts += 1;
            throw new InvalidUpstreamResponseError("anthropic", "bad json");
          },
          { maxRetries: 3, baseDelayMs: 1, timeoutMs: 200, provider: "anthropic" },
        ),
      (err: unknown) => err instanceof InvalidUpstreamResponseError,
    );
    assert.equal(attempts, 1);

    attempts = 0;
    const recovered = await withUpstreamRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new ProviderHttpError("anthropic", 503, "overloaded");
        }
        return "ok";
      },
      { maxRetries: 3, baseDelayMs: 1, timeoutMs: 200, provider: "anthropic" },
    );
    assert.equal(recovered, "ok");
    assert.equal(attempts, 3);

    attempts = 0;
    await assert.rejects(
      () =>
        withUpstreamRetry(
          async (signal) => {
            attempts += 1;
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, 500);
              signal.addEventListener("abort", () => {
                clearTimeout(t);
                reject(signal.reason);
              });
            });
            return "never";
          },
          { maxRetries: 2, baseDelayMs: 1, timeoutMs: 20, provider: "anthropic" },
        ),
      (err: unknown) => err instanceof UpstreamTimeoutError,
    );
    assert.equal(attempts, 3);

    attempts = 0;
    await assert.rejects(
      () =>
        withUpstreamRetry(
          async () => {
            attempts += 1;
            throw new TypeError("fetch failed");
          },
          { maxRetries: 1, baseDelayMs: 1, timeoutMs: 200, provider: "anthropic" },
        ),
      (err: unknown) =>
        err instanceof ProviderHttpError &&
        err.statusCode === 502 &&
        err.retryable === true,
    );
    assert.equal(attempts, 2);
  });
});
