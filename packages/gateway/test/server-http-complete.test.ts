import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { GatewayResponseSchema } from "@ecc-github-agents/core";
import { createGatewayServer, loadGatewayConfig } from "../dist/index.js";

function assertSecurityHeaders(headers: Headers): void {
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("x-frame-options"), "DENY");
  assert.equal(
    headers.get("content-security-policy"),
    "default-src 'none'; frame-ancestors 'none'",
  );
  assert.equal(headers.get("cache-control"), "no-store");
  assert.equal(
    headers.get("permissions-policy"),
    "camera=(), microphone=(), geolocation=()",
  );
  assert.equal(headers.get("access-control-allow-origin"), null);
}

function createLogCollector(): {
  stream: { write(chunk: string): void };
  raw: () => string;
} {
  const chunks: string[] = [];
  return {
    stream: {
      write(chunk: string): void {
        chunks.push(chunk);
      },
    },
    raw: () => chunks.join(""),
  };
}

describe("Gateway HTTP completion budgets, faults, EC-06, rate limits, and readiness", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-gw-complete-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces 429 rate limit, 402 budget caps (sequential & concurrent), EC-06 502 + ledger row, and 504 timeout", async () => {
    const scenarioPath = path.join(tmpDir, "fault-scenario.json");
    const ledgerPath = path.join(tmpDir, "faults", "usage.jsonl");
    fs.writeFileSync(
      scenarioPath,
      JSON.stringify({
        responses: [
          {
            matchAgent: "slow-race",
            delayMs: 60,
            content: "ok",
            inputTokens: 100,
            outputTokens: 50,
            costUsd: 0.05,
          },
          { matchAgent: "malformed-agent", malformed: true },
          { matchAgent: "retry-exhaust", status: 503 },
          { matchAgent: "non-retryable", status: 400 },
          { matchAgent: "upstream-402", status: 402 },
          { matchAgent: "timeout-agent", delayMs: 500, content: "late" },
        ],
      }),
      "utf8",
    );

    const devToken = crypto.randomBytes(24).toString("hex");
    const logs = createLogCollector();
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: devToken,
      GATEWAY_PROVIDER: "mock",
      ECC_MOCK_SCENARIO: scenarioPath,
      GATEWAY_LEDGER_PATH: ledgerPath,
      GATEWAY_RPM_LIMIT: "12",
      GATEWAY_UPSTREAM_TIMEOUT_MS: "100",
    });

    const gw = createGatewayServer(cfg, {
      logStream: logs.stream,
      errorLogStream: logs.stream,
      retryMaxAttempts: 1,
      retryBaseDelayMs: 1,
    });
    const bound = await gw.start();
    const base = `http://${bound.host}:${bound.port}`;

    const postComplete = (body: Record<string, unknown>) =>
      fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${devToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    try {
      // 1. Concurrent budget race (EC-03): $0.10 cap allows 1 standard call (~$0.062) and denies 2nd
      const [c1, c2] = await Promise.all([
        postComplete({
          runId: "race-run",
          agent: "slow-race",
          tier: "standard",
          maxBudgetUsd: 0.1,
          messages: [{ role: "user", content: "race 1" }],
        }),
        postComplete({
          runId: "race-run",
          agent: "slow-race",
          tier: "standard",
          maxBudgetUsd: 0.1,
          messages: [{ role: "user", content: "race 2" }],
        }),
      ]);
      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 402]);

      const deniedRes = c1.status === 402 ? c1 : c2;
      const deniedJson = (await deniedRes.json()) as {
        error: { code: string };
        budget: { scope: string };
        receipt: { digestSha256: string };
      };
      assert.equal(deniedJson.error.code, "BUDGET_EXCEEDED");
      assert.equal(deniedJson.budget.scope, "run");
      assert.match(deniedJson.receipt.digestSha256, /^[0-9a-f]{64}$/);

      // 2. EC-06: malformed upstream response -> 502 INVALID_UPSTREAM_RESPONSE + upstream_error ledger row
      const ec06 = await postComplete({
        runId: "ec06-run",
        agent: "malformed-agent",
        tier: "standard",
        maxBudgetUsd: 5,
        messages: [{ role: "user", content: "trigger ec06" }],
      });
      assert.equal(ec06.status, 502);
      const ec06Json = (await ec06.json()) as { error: { code: string } };
      assert.equal(ec06Json.error.code, "INVALID_UPSTREAM_RESPONSE");

      // 3. Retryable 503 exhausted on reasoning tier -> 502 UPSTREAM_EXHAUSTED
      const exhaust = await postComplete({
        runId: "exhaust-run",
        agent: "retry-exhaust",
        tier: "reasoning",
        maxBudgetUsd: 5,
        messages: [{ role: "user", content: "reasoning call" }],
      });
      assert.equal(exhaust.status, 502);
      const exhaustJson = (await exhaust.json()) as { error: { code: string } };
      assert.equal(exhaustJson.error.code, "UPSTREAM_EXHAUSTED");

      // 4. Non-retryable 400 -> 502 UPSTREAM_ERROR
      const nonRetry = await postComplete({
        runId: "nonretry-run",
        agent: "non-retryable",
        tier: "fast",
        maxBudgetUsd: 5,
        messages: [{ role: "user", content: "bad upstream" }],
      });
      assert.equal(nonRetry.status, 502);
      const nonRetryJson = (await nonRetry.json()) as { error: { code: string } };
      assert.equal(nonRetryJson.error.code, "UPSTREAM_ERROR");

      // 5. Simulated upstream 402 -> 402 BUDGET_EXCEEDED with receipt
      const up402 = await postComplete({
        runId: "up402-run",
        agent: "upstream-402",
        tier: "fast",
        maxBudgetUsd: 5,
        messages: [{ role: "user", content: "simulate 402" }],
      });
      assert.equal(up402.status, 402);

      // 6. Upstream timeout -> 504 UPSTREAM_TIMEOUT
      const timeoutRes = await postComplete({
        runId: "timeout-run",
        agent: "timeout-agent",
        tier: "fast",
        maxBudgetUsd: 5,
        messages: [{ role: "user", content: "slow" }],
      });
      assert.equal(timeoutRes.status, 504);
      const timeoutJson = (await timeoutRes.json()) as { error: { code: string } };
      assert.equal(timeoutJson.error.code, "UPSTREAM_TIMEOUT");

      const rows = await gw.ledger.readAll();
      assert.ok(rows.some((r) => r.runId === "ec06-run" && r.status === "upstream_error"));
      assert.ok(rows.some((r) => r.runId === "race-run" && r.status === "budget_exceeded"));
      assert.ok(rows.some((r) => r.runId === "race-run" && r.status === "ok"));

      // 7. Trigger 429 RATE_LIMITED
      let hit429 = false;
      for (let i = 0; i < 10; i += 1) {
        const res = await fetch(`${base}/v1/ledger/summary`, {
          headers: { authorization: `Bearer ${devToken}` },
        });
        if (res.status === 429) {
          hit429 = true;
          assert.ok(res.headers.get("retry-after"));
          assertSecurityHeaders(res.headers);
          break;
        }
      }
      assert.equal(hit429, true);
    } finally {
      await gw.close();
    }
  });

  it("returns 503 on /readyz when ledger directory is unwritable", async () => {
    const blockerFile = path.join(tmpDir, "unwritable-parent");
    fs.writeFileSync(blockerFile, "file-not-dir");
    const devToken = crypto.randomBytes(24).toString("hex");
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: devToken,
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: path.join(blockerFile, "usage.jsonl"),
    });
    const logs = createLogCollector();
    const gw = createGatewayServer(cfg, {
      logStream: logs.stream,
      errorLogStream: logs.stream,
    });
    const bound = await gw.start();
    try {
      const res = await fetch(`http://${bound.host}:${bound.port}/readyz`);
      assert.equal(res.status, 503);
      const body = (await res.json()) as { status: string; reason: string };
      assert.equal(body.status, "unready");
      assert.ok(body.reason.length > 0);
    } finally {
      await gw.close();
    }
  });

  it("scrubs secrets from provider output, enforces 429 on /v1/complete, and reports provider_not_ready on /readyz", async () => {
    const synthOutKey = ["sk", "-ant-", "C".repeat(24)].join("");
    const ledgerPath = path.join(tmpDir, "output-secret", "usage.jsonl");
    const devToken = crypto.randomBytes(24).toString("hex");
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: devToken,
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: ledgerPath,
      GATEWAY_RPM_LIMIT: "3",
    });

    const logs = createLogCollector();
    let readyFlag = false;
    const gw = createGatewayServer(cfg, {
      logStream: logs.stream,
      errorLogStream: logs.stream,
      provider: {
        name: "mock",
        resolveModel: () => "mock-standard-v1",
        isReady: () => readyFlag,
        complete: async () => ({
          model: "mock-standard-v1",
          content: `Model echoed secret ${synthOutKey}`,
          usage: { inputTokens: 50, cachedInputTokens: 0, outputTokens: 20 },
        }),
      },
    });
    const bound = await gw.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      const unready = await fetch(`${base}/readyz`);
      assert.equal(unready.status, 503);
      const unreadyBody = (await unready.json()) as { reason: string };
      assert.equal(unreadyBody.reason, "provider_not_ready");
      readyFlag = true;

      const r1 = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${devToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          runId: "scrub-run",
          agent: "leaky-model",
          tier: "standard",
          maxBudgetUsd: 5,
          messages: [{ role: "user", content: "hi" }],
        }),
      });
      assert.equal(r1.status, 200);
      const j1 = GatewayResponseSchema.parse(await r1.json());
      assert.equal(j1.content.includes(synthOutKey), false);
      assert.equal(j1.content.includes("[REDACTED]"), true);
      assert.equal(j1.redactionCount, 1);

      const sumUnauth = await fetch(`${base}/v1/ledger/summary`);
      assert.equal(sumUnauth.status, 401);

      const r2 = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${devToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          runId: "scrub-run-2",
          agent: "leaky-model",
          tier: "standard",
          maxBudgetUsd: 5,
          messages: [{ role: "user", content: "hi 2" }],
        }),
      });
      assert.equal(r2.status, 200);

      const r3 = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${devToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          runId: "scrub-run-3",
          agent: "leaky-model",
          tier: "standard",
          maxBudgetUsd: 5,
          messages: [{ role: "user", content: "hi 3" }],
        }),
      });
      assert.equal(r3.status, 429);
      assert.equal(logs.raw().includes(synthOutKey), false);
    } finally {
      await gw.close();
    }
  });
});
