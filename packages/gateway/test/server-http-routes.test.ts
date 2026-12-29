import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  computeReceiptDigest,
  GatewayResponseSchema,
  type GatewayResponseV1,
} from "@ecc-github-agents/core";
import { exportJWK, SignJWT, type JWK } from "jose";
import {
  createGatewayServer,
  loadGatewayConfig,
  type GatewayServerInstance,
} from "../dist/index.js";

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
  lines: () => Array<Record<string, unknown>>;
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
    lines: () =>
      chunks
        .join("")
        .split("\n")
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe("Gateway HTTP routes, security headers, OIDC, redaction, and repo scoping", () => {
  let tmpDir: string;
  let jwksServer: Server;
  let issuer: string;
  let jwksUrl: string;
  let privateKey: crypto.KeyObject;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-gw-routes-"));

    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const pubJwk: JWK = await exportJWK(pair.publicKey);
    pubJwk.kid = "http-routes-kid";
    pubJwk.alg = "RS256";
    pubJwk.use = "sig";

    jwksServer = http.createServer((req, res) => {
      if (req.url === "/.well-known/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [pubJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => {
      jwksServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = jwksServer.address() as AddressInfo;
    issuer = `http://127.0.0.1:${addr.port}`;
    jwksUrl = `${issuer}/.well-known/jwks`;
  });

  after(async () => {
    await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function mintJwt(repository: string, workflowRef?: string): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = { repository };
    if (workflowRef) {
      claims.job_workflow_ref = workflowRef;
    }
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "http-routes-kid" })
      .setIssuer(issuer)
      .setAudience("ecc-llm-gateway")
      .setNotBefore(nowSec - 5)
      .setExpirationTime(nowSec + 300)
      .sign(privateKey);
  }

  it("handles /healthz, /readyz, /v1/complete, /v1/ledger/summary, redaction, zero-secret logs, and repo scoping", async () => {
    const ledgerPath = path.join(tmpDir, "main", "usage.jsonl");
    const capturePath = path.join(tmpDir, "main", "capture.jsonl");
    const logs = createLogCollector();

    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_OIDC_ISSUER: issuer,
      GATEWAY_OIDC_JWKS_URL: jwksUrl,
      GATEWAY_ALLOWED_REPOS: "example-org/alpha,example-org/beta",
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: ledgerPath,
      ECC_MOCK_CAPTURE_PATH: capturePath,
      GATEWAY_RPM_LIMIT: "60",
    });

    const gw: GatewayServerInstance = createGatewayServer(cfg, {
      logStream: logs.stream,
      errorLogStream: logs.stream,
      retryBaseDelayMs: 1,
    });
    const bound = await gw.start();
    assert.equal(bound.host, "127.0.0.1");
    assert.ok(bound.port > 0);
    const base = `http://${bound.host}:${bound.port}`;

    try {
      const startLine = logs.lines().find((l) => l.event === "gateway_listening");
      assert.ok(startLine);
      assert.equal(startLine.host, "127.0.0.1");
      assert.equal(startLine.port, bound.port);

      // GET /healthz + 405 on POST
      const healthRes = await fetch(`${base}/healthz`);
      assert.equal(healthRes.status, 200);
      assertSecurityHeaders(healthRes.headers);
      const healthBody = (await healthRes.json()) as Record<string, unknown>;
      assert.equal(healthBody.status, "ok");
      assert.equal(healthBody.provider, "mock");
      assert.equal(healthBody.authMode, "oidc");
      assert.equal(typeof healthBody.uptimeSeconds, "number");

      const healthPost = await fetch(`${base}/healthz`, { method: "POST" });
      assert.equal(healthPost.status, 405);
      assert.equal(healthPost.headers.get("allow"), "GET");
      assertSecurityHeaders(healthPost.headers);

      // GET /readyz + 405 on POST
      const readyRes = await fetch(`${base}/readyz`);
      assert.equal(readyRes.status, 200);
      assertSecurityHeaders(readyRes.headers);
      const readyBody = (await readyRes.json()) as { status: string; records: number };
      assert.equal(readyBody.status, "ready");
      assert.equal(readyBody.records, 0);

      const readyPost = await fetch(`${base}/readyz`, { method: "POST" });
      assert.equal(readyPost.status, 405);
      assert.equal(readyPost.headers.get("allow"), "GET");

      // Disallowed methods on /v1/complete (405 before auth)
      for (const m of ["GET", "DELETE", "PUT"]) {
        const res = await fetch(`${base}/v1/complete`, { method: m });
        assert.equal(res.status, 405);
        assert.equal(res.headers.get("allow"), "POST");
        assertSecurityHeaders(res.headers);
      }

      // Unknown route -> 404 with security headers
      const notFound = await fetch(`${base}/does-not-exist`);
      assert.equal(notFound.status, 404);
      assertSecurityHeaders(notFound.headers);

      // Unauthenticated /v1/complete -> 401
      const unauth = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unauth.status, 401);
      assertSecurityHeaders(unauth.headers);

      const jwtAlpha = await mintJwt("example-org/alpha");
      const jwtBeta = await mintJwt("example-org/beta");
      const jwtUnlisted = await mintJwt("example-org/unlisted");

      // Unlisted repo -> 403
      const forbidden = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtUnlisted}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
      assert.equal(forbidden.status, 403);

      // Non-JSON content-type -> 415
      const nonJson = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "content-type": "text/plain",
        },
        body: "hello",
      });
      assert.equal(nonJson.status, 415);

      // Malformed JSON -> 400
      const badJson = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "content-type": "application/json",
        },
        body: "{bad",
      });
      assert.equal(badJson.status, 400);

      // Schema validation failure (empty messages) -> 400
      const badSchema = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          runId: "r1",
          agent: "planner",
          tier: "standard",
          maxBudgetUsd: 1,
          messages: [],
        }),
      });
      assert.equal(badSchema.status, 400);

      // Oversized body with Content-Length > 512 KB -> 413
      const hugePayload = JSON.stringify({
        runId: "r1",
        agent: "planner",
        tier: "standard",
        maxBudgetUsd: 1,
        messages: [{ role: "user", content: "x".repeat(600_000) }],
      });
      const hugeRes = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "content-type": "application/json",
        },
        body: hugePayload,
      });
      assert.equal(hugeRes.status, 413);
      assertSecurityHeaders(hugeRes.headers);

      // Oversized chunked body without Content-Length -> 413 (EC-02)
      const chunkedStatus = await new Promise<number>((resolve, reject) => {
        let settled = false;
        const req = http.request(
          {
            hostname: bound.host,
            port: bound.port,
            path: "/v1/complete",
            method: "POST",
            headers: {
              authorization: `Bearer ${jwtAlpha}`,
              "content-type": "application/json",
              "transfer-encoding": "chunked",
            },
          },
          (res) => {
            res.resume();
            if (!settled) {
              settled = true;
              resolve(res.statusCode ?? 0);
            }
          },
        );
        req.on("error", (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        req.write(
          '{"runId":"r","agent":"a","tier":"fast","maxBudgetUsd":1,"messages":[{"role":"user","content":"',
        );
        req.write("z".repeat(300_000));
        req.write("z".repeat(260_000));
        req.end('"}]}');
      });
      assert.equal(chunkedStatus, 413);

      // Valid completion with dynamically constructed synthetic secrets -> redacted before upstream
      const synthGh = ["ghp", "_", "A".repeat(36)].join("");
      const synthAnt = ["sk", "-ant-", "B".repeat(24)].join("");
      const synthPem = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
      const promptSentinel = "UNIQUE_PROMPT_BODY_SHOULD_NOT_LOG";

      const okAlpha = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          runId: "run-alpha-1",
          agent: "code-reviewer",
          tier: "standard",
          maxBudgetUsd: 5,
          systemPrefix: `Prefix with ${synthPem}`,
          messages: [
            {
              role: "user",
              content: `${promptSentinel} tokens: ${synthGh} and ${synthAnt}`,
            },
          ],
          metadata: { dimension: "security", prNumber: 12 },
        }),
      });
      assert.equal(okAlpha.status, 200);
      assertSecurityHeaders(okAlpha.headers);
      const respAlpha: GatewayResponseV1 = GatewayResponseSchema.parse(
        await okAlpha.json(),
      );
      assert.equal(respAlpha.redactionCount, 3);
      assert.equal(
        respAlpha.receipt.digestSha256,
        computeReceiptDigest({
          requestId: respAlpha.requestId,
          runId: respAlpha.receipt.runId,
          repository: respAlpha.receipt.repository,
          tier: respAlpha.receipt.tier,
          costUsd: respAlpha.receipt.costUsd,
          timestamp: respAlpha.receipt.timestamp,
        }),
      );

      // Verify mock capture received REDACTED payload (zero raw secrets)
      const captureRaw = fs.readFileSync(capturePath, "utf8");
      assert.equal(captureRaw.includes(synthGh), false);
      assert.equal(captureRaw.includes(synthAnt), false);
      assert.equal(captureRaw.includes(synthPem), false);
      assert.equal(captureRaw.includes("[REDACTED]"), true);

      // Second repo completion for caller-repo ledger scoping
      const okBeta = await fetch(`${base}/v1/complete`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwtBeta}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          runId: "run-beta-1",
          agent: "planner",
          tier: "reasoning",
          maxBudgetUsd: 5,
          messages: [{ role: "user", content: "Plan architecture" }],
        }),
      });
      assert.equal(okBeta.status, 200);
      const respBeta = GatewayResponseSchema.parse(await okBeta.json());

      // GET /v1/ledger/summary scoped strictly to caller repository
      const sumAlphaRes = await fetch(`${base}/v1/ledger/summary`, {
        headers: { authorization: `Bearer ${jwtAlpha}` },
      });
      assert.equal(sumAlphaRes.status, 200);
      const sumAlpha = (await sumAlphaRes.json()) as {
        totalCostUsd: number;
        runCount: number;
        dailyCostUsd: number;
      };
      assert.equal(sumAlpha.runCount, 1);
      assert.equal(sumAlpha.totalCostUsd, respAlpha.costUsd);

      const sumBetaRes = await fetch(`${base}/v1/ledger/summary`, {
        headers: { authorization: `Bearer ${jwtBeta}` },
      });
      assert.equal(sumBetaRes.status, 200);
      const sumBeta = (await sumBetaRes.json()) as {
        totalCostUsd: number;
        runCount: number;
      };
      assert.equal(sumBeta.runCount, 1);
      assert.equal(sumBeta.totalCostUsd, respBeta.costUsd);

      const sumPost = await fetch(`${base}/v1/ledger/summary`, { method: "POST" });
      assert.equal(sumPost.status, 405);
      assert.equal(sumPost.headers.get("allow"), "GET");

      // Zero secrets, tokens, or prompt text in logs; all 4xx logged at warn
      const allLogText = logs.raw();
      assert.equal(allLogText.includes(jwtAlpha), false);
      assert.equal(allLogText.includes(jwtBeta), false);
      assert.equal(allLogText.includes(synthGh), false);
      assert.equal(allLogText.includes(synthAnt), false);
      assert.equal(allLogText.includes(synthPem), false);
      assert.equal(allLogText.includes(promptSentinel), false);

      const fourXxLogs = logs
        .lines()
        .filter(
          (l) =>
            typeof l.statusCode === "number" &&
            l.statusCode >= 400 &&
            l.statusCode < 500,
        );
      assert.ok(fourXxLogs.length > 0);
      for (const entry of fourXxLogs) {
        assert.equal(entry.level, "warn");
      }
    } finally {
      await gw.close();
    }
  });

  it("extracts rightmost untrusted X-Forwarded-For IP when GATEWAY_TRUSTED_PROXY_HOPS=2, collapses spoofed leftmost IPs, and falls back on malformed/missing XFF", async () => {
    const ledgerPath = path.join(tmpDir, "xff-hops2", "usage.jsonl");
    const logs = createLogCollector();
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_OIDC_ISSUER: issuer,
      GATEWAY_OIDC_JWKS_URL: jwksUrl,
      GATEWAY_ALLOWED_REPOS: "example-org/alpha,example-org/beta",
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: ledgerPath,
      GATEWAY_RPM_LIMIT: "2",
      GATEWAY_TRUSTED_PROXY_HOPS: "2",
    });

    const gw = createGatewayServer(cfg, {
      logStream: logs.stream,
      errorLogStream: logs.stream,
    });
    const bound = await gw.start();
    const base = `http://${bound.host}:${bound.port}`;
    const jwtAlpha = await mintJwt("example-org/alpha");
    const jwtBeta = await mintJwt("example-org/beta");

    try {
      // 1. Client A (198.51.100.10) exhausts 2 RPM with varying spoofed leftmost IPs (EC-06)
      const a1 = await fetch(`${base}/v1/ledger/summary`, {
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "x-forwarded-for": "1.2.3.4, 5.6.7.8, 198.51.100.10, 10.0.0.1",
        },
      });
      assert.equal(a1.status, 200);

      const a2 = await fetch(`${base}/v1/ledger/summary`, {
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "x-forwarded-for": "9.9.9.9, 198.51.100.10, 10.0.0.2",
        },
      });
      assert.equal(a2.status, 200);

      const a3 = await fetch(`${base}/v1/ledger/summary`, {
        headers: {
          authorization: `Bearer ${jwtAlpha}`,
          "x-forwarded-for": "203.0.113.99, 198.51.100.10, 10.0.0.3",
        },
      });
      assert.equal(a3.status, 429);
      assert.ok(a3.headers.get("retry-after"));

      // 2. Client B (198.51.100.20) has an independent pre-auth bucket
      const b1 = await fetch(`${base}/v1/ledger/summary`, {
        headers: {
          authorization: `Bearer ${jwtBeta}`,
          "x-forwarded-for": "1.2.3.4, 198.51.100.20, 10.0.0.1",
        },
      });
      assert.equal(b1.status, 200);

      const b2 = await fetch(`${base}/v1/ledger/summary`, {
        headers: {
          "x-forwarded-for": "8.8.8.8, 198.51.100.20, 10.0.0.9",
        },
      });
      assert.equal(b2.status, 401);

      const b3 = await fetch(`${base}/v1/ledger/summary`, {
        headers: {
          "x-forwarded-for": "7.7.7.7, 198.51.100.20, 10.0.0.8",
        },
      });
      assert.equal(b3.status, 429);

      // 3. Missing, short (< 2 hops), and malformed XFF all fall back to socket IP (127.0.0.1) bucket (EC-07)
      const fMissing = await fetch(`${base}/v1/ledger/summary`);
      assert.equal(fMissing.status, 401);

      const fShort = await fetch(`${base}/v1/ledger/summary`, {
        headers: { "x-forwarded-for": "198.51.100.55" },
      });
      assert.equal(fShort.status, 401);

      const fMalformed = await fetch(`${base}/v1/ledger/summary`, {
        headers: { "x-forwarded-for": "spoofed-not-an-ip, 10.0.0.1" },
      });
      assert.equal(fMalformed.status, 429);
    } finally {
      await gw.close();
    }
  });

  it("ignores X-Forwarded-For when GATEWAY_TRUSTED_PROXY_HOPS=0", async () => {
    const ledgerPath = path.join(tmpDir, "xff-hops0", "usage.jsonl");
    const logs = createLogCollector();
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_OIDC_ISSUER: issuer,
      GATEWAY_OIDC_JWKS_URL: jwksUrl,
      GATEWAY_ALLOWED_REPOS: "example-org/alpha",
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: ledgerPath,
      GATEWAY_RPM_LIMIT: "2",
      GATEWAY_TRUSTED_PROXY_HOPS: "0",
    });

    const gw = createGatewayServer(cfg, {
      logStream: logs.stream,
      errorLogStream: logs.stream,
    });
    const bound = await gw.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      const r1 = await fetch(`${base}/v1/ledger/summary`, {
        headers: { "x-forwarded-for": "198.51.100.1, 10.0.0.1" },
      });
      assert.equal(r1.status, 401);

      const r2 = await fetch(`${base}/v1/ledger/summary`, {
        headers: { "x-forwarded-for": "198.51.100.2, 10.0.0.2" },
      });
      assert.equal(r2.status, 401);

      const r3 = await fetch(`${base}/v1/ledger/summary`, {
        headers: { "x-forwarded-for": "198.51.100.3, 10.0.0.3" },
      });
      assert.equal(r3.status, 429);
    } finally {
      await gw.close();
    }
  });
});
