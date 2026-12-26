import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { StateStoreLedgerRowV1 } from "@ecc-github-agents/core";
import { exportJWK, SignJWT, type JWK } from "jose";
import {
  AuthError,
  BudgetEnforcer,
  createGatewayServer,
  JsonlLedgerStore,
  loadGatewayConfig,
  OidcVerifier,
  signAwsSigV4Headers,
} from "../dist/index.js";

describe("Gate 2 security & correctness regressions", () => {
  let tmpDir: string;
  let jwksServer: Server;
  let issuer: string;
  let jwksUrl: string;
  let privateKey: crypto.KeyObject;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-gw-gate2-"));
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const pubJwk: JWK = await exportJWK(pair.publicKey);
    pubJwk.kid = "gate2-kid";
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

  async function signJwt(
    repository: string,
    workflowRef: string,
  ): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    return new SignJWT({ repository, job_workflow_ref: workflowRef })
      .setProtectedHeader({ alg: "RS256", kid: "gate2-kid" })
      .setIssuer(issuer)
      .setAudience("ecc-llm-gateway")
      .setNotBefore(nowSec - 5)
      .setExpirationTime(nowSec + 300)
      .sign(privateKey);
  }

  it("[P0] blocks workflow_ref ref-suffix spoofing and path traversal/control chars", async () => {
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_OIDC_ISSUER: issuer,
      GATEWAY_OIDC_JWKS_URL: jwksUrl,
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_ALLOWED_WORKFLOWS: [
        "example-org/repo/.github/workflows/deploy.yml@refs/heads/main",
        "example-org/repo/.github/workflows/release.yml@refs/tags/",
        "example-org/repo/.github/workflows/shared/",
      ].join(","),
      GATEWAY_PROVIDER: "mock",
    });
    const verifier = new OidcVerifier(cfg);

    // Exact match passes
    const exact = await signJwt(
      "example-org/repo",
      "example-org/repo/.github/workflows/deploy.yml@refs/heads/main",
    );
    const caller = await verifier.verify({ authorizationHeader: `Bearer ${exact}` });
    assert.equal(caller.repository, "example-org/repo");

    // Explicit ref-namespace prefix (@refs/tags/) passes
    const tagRef = await signJwt(
      "example-org/repo",
      "example-org/repo/.github/workflows/release.yml@refs/tags/v1.0.0",
    );
    await verifier.verify({ authorizationHeader: `Bearer ${tagRef}` });

    // Ref-suffix spoofing (@refs/heads/main-evil) MUST fail 403
    const spoofedRefs = [
      "example-org/repo/.github/workflows/deploy.yml@refs/heads/main-evil",
      "example-org/repo/.github/workflows/deploy.yml@refs/heads/main/extra",
      "example-org/repo/.github/workflows/shared/../../evil.yml@refs/heads/main",
      "example-org/repo/.github/workflows/shared/sub\\evil.yml@refs/heads/main",
      "example-org/repo/.github/workflows/shared/a.yml\n@refs/heads/main",
      "example-org/repo/.github/workflows/shared/./ok.yml@refs/heads/main",
    ];
    for (const badRef of spoofedRefs) {
      const token = await signJwt("example-org/repo", badRef);
      await assert.rejects(
        () => verifier.verify({ authorizationHeader: `Bearer ${token}` }),
        (err: unknown) =>
          err instanceof AuthError &&
          err.statusCode === 403 &&
          err.code === "FORBIDDEN_CALLER",
        `Expected 403 FORBIDDEN_CALLER for workflowRef=${JSON.stringify(badRef)}`,
      );
    }
  });

  it("[P1] prevents sequential cap overshoot and concurrent Promise.all overshoot on run, PR, and daily caps", async () => {
    const enforcer = new BudgetEnforcer({
      dailyUsdCap: 0.5,
      prUsdCap: 0.5,
      maxStepUsd: 0.5,
    });
    const now = new Date("2026-12-26T18:00:00.000Z");

    // Seed $0.465 spent -> next reasoning request (~$0.3072) MUST be denied (0.465 + 0.3072 = 0.7722 > 0.50)
    enforcer.hydrateFromRows(
      [
        {
          schemaVersion: "ecc.state-store.v1",
          recordType: "llm_completion",
          timestamp: now.toISOString(),
          requestId: "req_seed",
          runId: "run-seq",
          repository: "example-org/repo",
          agent: "planner",
          tier: "reasoning",
          provider: "mock",
          model: "mock-reasoning-v1",
          inputTokens: 100,
          cachedInputTokens: 0,
          outputTokens: 100,
          costUsd: 0.465,
          redactionCount: 0,
          status: "ok",
        },
      ],
      now,
    );
    const seqDenied = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-seq",
      tier: "reasoning",
      maxBudgetUsd: 0.5,
      estimatedInputTokens: 100,
      maxTokens: 4096,
      now,
    });
    assert.equal(seqDenied.ok, false);
    if (!seqDenied.ok) {
      assert.equal(seqDenied.scope, "run");
    }

    // Concurrent HTTP burst with mock costUsd=$0.20 against $0.50 daily cap: max 2 succeed ($0.40 <= $0.50)
    const scenarioPath = path.join(tmpDir, "concurrent-cap.json");
    const ledgerPath = path.join(tmpDir, "concurrent-cap", "usage.jsonl");
    fs.writeFileSync(
      scenarioPath,
      JSON.stringify({
        responses: [
          {
            matchAgent: "burst-agent",
            delayMs: 40,
            content: "burst ok",
            inputTokens: 50,
            outputTokens: 50,
            costUsd: 0.2,
          },
        ],
      }),
      "utf8",
    );
    const devToken = crypto.randomBytes(24).toString("hex");
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: devToken,
      GATEWAY_PROVIDER: "mock",
      ECC_MOCK_SCENARIO: scenarioPath,
      GATEWAY_LEDGER_PATH: ledgerPath,
      GATEWAY_DAILY_USD_CAP: "0.50",
      GATEWAY_PR_USD_CAP: "0.50",
      GATEWAY_RPM_LIMIT: "50",
    });
    const gw = createGatewayServer(cfg, {
      logStream: { write: () => undefined },
    });
    const bound = await gw.start();
    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          fetch(`http://${bound.host}:${bound.port}/v1/complete`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${devToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              runId: `burst-run-${idx}`,
              agent: "burst-agent",
              tier: "fast",
              maxBudgetUsd: 0.5,
              maxTokens: 128,
              messages: [{ role: "user", content: `burst ${idx}` }],
              metadata: { prNumber: 77 },
            }),
          }),
        ),
      );
      const okCount = results.filter((r) => r.status === 200).length;
      const capCount = results.filter((r) => r.status === 402).length;
      assert.equal(okCount, 2);
      assert.equal(capCount, 6);
      assert.ok(gw.budgetEnforcer.getDailySpentUsd() <= 0.5);
      assert.ok(gw.budgetEnforcer.getPrSpentUsd("local/dev-loopback", 77) <= 0.5);
    } finally {
      await gw.close();
    }
  });

  it("[P1] computes AWS SigV4 Bedrock signature with double-encoded %253A CanonicalURI", () => {
    const fixedDate = new Date("2026-12-26T12:00:00.000Z");
    const model = "anthropic.claude-3-5-sonnet-20241022-v2:0";
    const url = new URL(
      `https://bedrock-runtime.us-east-1.amazonaws.com/model/${encodeURIComponent(model)}/invoke`,
    );
    const body = JSON.stringify({ anthropic_version: "bedrock-2023-05-31" });
    const headers = signAwsSigV4Headers({
      url,
      method: "POST",
      body,
      region: "us-east-1",
      service: "bedrock",
      accessKeyId: ["AKIA", "EXAMPLEKEYID1234"].join(""),
      secretAccessKey: "example-secret-key",
      now: fixedDate,
    });

    const sigMatch = /Signature=([0-9a-f]{64})$/.exec(headers.authorization ?? "");
    assert.ok(sigMatch);

    const payloadHash = crypto.createHash("sha256").update(body, "utf8").digest("hex");
    const buildExpectedSig = (canonicalUri: string): string => {
      const canonicalHeaders =
        `content-type:application/json\nhost:bedrock-runtime.us-east-1.amazonaws.com\nx-amz-content-sha256:${payloadHash}\nx-amz-date:20261226T120000Z\n`;
      const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
      const canonicalRequest = `POST\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
      const stringToSign = [
        "AWS4-HMAC-SHA256",
        "20261226T120000Z",
        "20261226/us-east-1/bedrock/aws4_request",
        crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
      ].join("\n");
      const hmac = (k: Buffer | string, d: string) =>
        crypto.createHmac("sha256", k).update(d, "utf8").digest();
      const kSigning = hmac(
        hmac(hmac(hmac("AWS4example-secret-key", "20261226"), "us-east-1"), "bedrock"),
        "aws4_request",
      );
      return crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
    };

    const doubleEncodedSig = buildExpectedSig(
      "/model/anthropic.claude-3-5-sonnet-20241022-v2%253A0/invoke",
    );
    const singleEncodedSig = buildExpectedSig(
      "/model/anthropic.claude-3-5-sonnet-20241022-v2%3A0/invoke",
    );
    assert.equal(sigMatch[1], doubleEncodedSig);
    assert.notEqual(sigMatch[1], singleEncodedSig);
  });

  it("[P1] rate-limits unauthenticated requests with varying Authorization headers by IP", async () => {
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_OIDC_ISSUER: issuer,
      GATEWAY_OIDC_JWKS_URL: jwksUrl,
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: path.join(tmpDir, "rl-test", "usage.jsonl"),
      GATEWAY_RPM_LIMIT: "3",
    });
    const gw = createGatewayServer(cfg, {
      logStream: { write: () => undefined },
    });
    const bound = await gw.start();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await fetch(`http://${bound.host}:${bound.port}/v1/complete`, {
          method: "POST",
          headers: {
            authorization: `Bearer bogus-nonce-${crypto.randomUUID()}`,
            "content-type": "application/json",
          },
          body: "{}",
        });
        statuses.push(res.status);
      }
      assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
    } finally {
      await gw.close();
    }
  });

  it("[P1] rejects parent-directory symlink in ledger path and [P2] serves O(1) /readyz count", async () => {
    const outsideDir = path.join(tmpDir, "outside-target");
    fs.mkdirSync(outsideDir, { recursive: true });
    const symlinkParent = path.join(tmpDir, "symlink-parent");
    fs.symlinkSync(outsideDir, symlinkParent);

    const evilLedger = new JsonlLedgerStore({
      filePath: path.join(symlinkParent, "nested", "usage.jsonl"),
    });
    const check = await evilLedger.checkWritable();
    assert.equal(check.ok, false);
    if (!check.ok) {
      assert.equal(check.reason, "ledger_symlink_forbidden");
    }

    const row: StateStoreLedgerRowV1 = {
      schemaVersion: "ecc.state-store.v1",
      recordType: "llm_completion",
      timestamp: new Date().toISOString(),
      requestId: "req_sym_1",
      runId: "run-sym",
      repository: "example-org/repo",
      agent: "planner",
      tier: "fast",
      provider: "mock",
      model: "mock-fast-v1",
      inputTokens: 10,
      cachedInputTokens: 0,
      outputTokens: 10,
      costUsd: 0.001,
      redactionCount: 0,
      status: "ok",
    };
    await assert.rejects(
      () => evilLedger.append(row),
      (err: unknown) =>
        (err as NodeJS.ErrnoException).code === "SYMLINK_FORBIDDEN",
    );
    assert.equal(fs.existsSync(path.join(outsideDir, "nested")), false);

    // O(1) /readyz record count stays accurate without re-calling readAll
    const cleanLedger = new JsonlLedgerStore({
      filePath: path.join(tmpDir, "o1-ready", "usage.jsonl"),
    });
    await cleanLedger.readAll();
    let readAllCalls = 0;
    const origReadAll = cleanLedger.readAll.bind(cleanLedger);
    cleanLedger.readAll = async () => {
      readAllCalls += 1;
      return origReadAll();
    };
    await cleanLedger.append(row);
    await cleanLedger.append({ ...row, requestId: "req_sym_2" });
    assert.equal(await cleanLedger.countRecords(), 2);
    assert.equal(readAllCalls, 0);
  });
});
