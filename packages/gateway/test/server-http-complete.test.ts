import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { GatewayResponseSchema } from "@ecc-github-agents/core";
import { exportJWK, SignJWT, type JWK } from "jose";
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

  it("executes full POST /v1/complete with vertex-anthropic + metadata mode + GATEWAY_TRUSTED_PROXY_HOPS=2 (401 single-retry, metadata 500, zero token leakage)", async () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pubJwk: JWK = await exportJWK(pair.publicKey);
    pubJwk.kid = "vtx-e2e-kid";
    pubJwk.alg = "RS256";
    pubJwk.use = "sig";

    const jwksServer: Server = http.createServer((req, res) => {
      if (req.url === "/.well-known/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [pubJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    let metaTokenCounter = 0;
    let metaShouldFail = false;
    const metaFlavors: Array<string | string[] | undefined> = [];
    const metaSensitiveError = "META_INTERNAL_500_SECRET_BODY";
    const metaTokenPrefix = "e2e-metadata-secret-tok-";

    const metadataServer: Server = http.createServer((req, res) => {
      metaFlavors.push(req.headers["metadata-flavor"]);
      if (metaShouldFail) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end(metaSensitiveError);
        return;
      }
      metaTokenCounter += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: `${metaTokenPrefix}${metaTokenCounter}`,
          expires_in: 3600,
          token_type: "Bearer",
        }),
      );
    });

    const vertexRequests: Array<{ url: string; auth: string | undefined }> = [];
    const vertexServer: Server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        vertexRequests.push({
          url: req.url ?? "",
          auth: req.headers.authorization,
        });
        if (vertexRequests.length === 1) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "expired_token_trigger_refresh" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            content: [{ type: "text", text: "Vertex E2E OK" }],
            usage: {
              input_tokens: 120,
              cache_read_input_tokens: 40,
              output_tokens: 30,
            },
          }),
        );
      });
    });

    await Promise.all([
      new Promise<void>((r) => jwksServer.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => metadataServer.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => vertexServer.listen(0, "127.0.0.1", r)),
    ]);

    const issuer = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}`;
    const metadataUrl = `http://127.0.0.1:${(metadataServer.address() as AddressInfo).port}/computeMetadata/v1/instance/service-accounts/default/token`;
    const vertexBaseUrl = `http://127.0.0.1:${(vertexServer.address() as AddressInfo).port}`;

    const mintJwt = async (repository: string): Promise<string> => {
      const nowSec = Math.floor(Date.now() / 1000);
      return new SignJWT({ repository })
        .setProtectedHeader({ alg: "RS256", kid: "vtx-e2e-kid" })
        .setIssuer(issuer)
        .setAudience("ecc-llm-gateway")
        .setNotBefore(nowSec - 5)
        .setExpirationTime(nowSec + 300)
        .sign(pair.privateKey);
    };

    try {
      const jwtAlpha = await mintJwt("example-org/alpha");

      // Part A: HOPS=2 pre-auth XFF bucket enforcement + 401 single-retry -> 200 OK + ledger row
      const ledgerPathA = path.join(tmpDir, "vtx-e2e-a", "usage.jsonl");
      const logsA = createLogCollector();
      const cfgA = loadGatewayConfig({
        GATEWAY_HOST: "127.0.0.1",
        GATEWAY_PORT: "0",
        GATEWAY_AUTH_MODE: "oidc",
        GATEWAY_OIDC_ISSUER: issuer,
        GATEWAY_OIDC_JWKS_URL: `${issuer}/.well-known/jwks`,
        GATEWAY_ALLOWED_REPOS: "example-org/alpha",
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-e2e-project",
        VERTEX_REGION: "global",
        VERTEX_BASE_URL: vertexBaseUrl,
        VERTEX_METADATA_URL: metadataUrl,
        GATEWAY_TRUSTED_PROXY_HOPS: "2",
        GATEWAY_RPM_LIMIT: "2",
        GATEWAY_LEDGER_PATH: ledgerPathA,
      });

      const gwA = createGatewayServer(cfgA, {
        logStream: logsA.stream,
        errorLogStream: logsA.stream,
        retryMaxAttempts: 1,
        retryBaseDelayMs: 1,
      });
      const boundA = await gwA.start();
      const baseA = `http://${boundA.host}:${boundA.port}`;

      try {
        // Exhaust pre-auth bucket for 198.51.100.10 (spoofed leftmost IP ignored)
        const u1 = await fetch(`${baseA}/v1/complete`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "1.2.3.4, 198.51.100.10, 10.0.0.1",
          },
          body: "{}",
        });
        assert.equal(u1.status, 401);

        const u2 = await fetch(`${baseA}/v1/complete`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "9.9.9.9, 198.51.100.10, 10.0.0.2",
          },
          body: "{}",
        });
        assert.equal(u2.status, 401);

        const u3 = await fetch(`${baseA}/v1/complete`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "8.8.8.8, 198.51.100.10, 10.0.0.3",
          },
          body: "{}",
        });
        assert.equal(u3.status, 429);

        // Distinct client IP (198.51.100.20) succeeds via 401 single-retry -> 200 OK
        const okRes = await fetch(`${baseA}/v1/complete`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${jwtAlpha}`,
            "content-type": "application/json",
            "x-forwarded-for": "1.2.3.4, 198.51.100.20, 10.0.0.1",
          },
          body: JSON.stringify({
            runId: "vtx-e2e-ok",
            agent: "planner",
            tier: "standard",
            maxBudgetUsd: 5,
            messages: [{ role: "user", content: "Run vertex global" }],
          }),
        });
        assert.equal(okRes.status, 200);
        assertSecurityHeaders(okRes.headers);
        const parsedOk = GatewayResponseSchema.parse(await okRes.json());
        assert.equal(parsedOk.provider, "vertex-anthropic");
        assert.equal(parsedOk.content, "Vertex E2E OK");
        assert.equal(parsedOk.usage.inputTokens, 160);
        assert.equal(parsedOk.usage.cachedInputTokens, 40);
        assert.equal(parsedOk.usage.outputTokens, 30);

        assert.equal(metaTokenCounter, 2);
        assert.deepEqual(metaFlavors, ["Google", "Google"]);
        assert.equal(vertexRequests.length, 2);
        assert.match(
          vertexRequests[0]!.url,
          /^\/v1\/projects\/demo-e2e-project\/locations\/global\/publishers\/anthropic\/models\/.*:rawPredict$/,
        );
        assert.equal(
          vertexRequests[0]!.auth,
          `Bearer ${metaTokenPrefix}1`,
        );
        assert.equal(
          vertexRequests[1]!.auth,
          `Bearer ${metaTokenPrefix}2`,
        );

        const rowsA = await gwA.ledger.readAll();
        assert.ok(
          rowsA.some(
            (r) =>
              r.runId === "vtx-e2e-ok" &&
              r.provider === "vertex-anthropic" &&
              r.status === "ok",
          ),
        );
        assert.equal(logsA.raw().includes(metaTokenPrefix), false);
      } finally {
        await gwA.close();
      }

      // Part B: Metadata server HTTP 500 -> 502 UPSTREAM_ERROR + upstream_error ledger row + zero leakage
      metaShouldFail = true;
      const ledgerPathB = path.join(tmpDir, "vtx-e2e-b", "usage.jsonl");
      const logsB = createLogCollector();
      const cfgB = loadGatewayConfig({
        GATEWAY_HOST: "127.0.0.1",
        GATEWAY_PORT: "0",
        GATEWAY_AUTH_MODE: "oidc",
        GATEWAY_OIDC_ISSUER: issuer,
        GATEWAY_OIDC_JWKS_URL: `${issuer}/.well-known/jwks`,
        GATEWAY_ALLOWED_REPOS: "example-org/alpha",
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-e2e-project",
        VERTEX_REGION: "global",
        VERTEX_BASE_URL: vertexBaseUrl,
        VERTEX_METADATA_URL: metadataUrl,
        GATEWAY_TRUSTED_PROXY_HOPS: "2",
        GATEWAY_LEDGER_PATH: ledgerPathB,
      });

      const gwB = createGatewayServer(cfgB, {
        logStream: logsB.stream,
        errorLogStream: logsB.stream,
        retryMaxAttempts: 1,
        retryBaseDelayMs: 1,
      });
      const boundB = await gwB.start();
      const baseB = `http://${boundB.host}:${boundB.port}`;

      try {
        const failRes = await fetch(`${baseB}/v1/complete`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${jwtAlpha}`,
            "content-type": "application/json",
            "x-forwarded-for": "1.2.3.4, 198.51.100.30, 10.0.0.1",
          },
          body: JSON.stringify({
            runId: "vtx-e2e-meta500",
            agent: "planner",
            tier: "standard",
            maxBudgetUsd: 5,
            messages: [{ role: "user", content: "Trigger metadata 500" }],
          }),
        });
        assert.equal(failRes.status, 502);
        assertSecurityHeaders(failRes.headers);
        const failJson = (await failRes.json()) as {
          error: { code: string; message: string };
        };
        assert.equal(failJson.error.code, "UPSTREAM_ERROR");
        assert.equal(failJson.error.message.includes(metaSensitiveError), false);

        const rowsB = await gwB.ledger.readAll();
        assert.ok(
          rowsB.some(
            (r) =>
              r.runId === "vtx-e2e-meta500" &&
              r.provider === "vertex-anthropic" &&
              r.status === "upstream_error",
          ),
        );
        assert.equal(logsB.raw().includes(metaSensitiveError), false);
        assert.equal(logsB.raw().includes(metaTokenPrefix), false);
      } finally {
        await gwB.close();
      }
    } finally {
      await Promise.all([
        new Promise<void>((r) => jwksServer.close(() => r())),
        new Promise<void>((r) => metadataServer.close(() => r())),
        new Promise<void>((r) => vertexServer.close(() => r())),
      ]);
    }
  });
});
