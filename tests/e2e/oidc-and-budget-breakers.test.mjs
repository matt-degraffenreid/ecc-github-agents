import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  StateStoreLedgerRowSchema,
  TelemetrySummarySchema,
} from "@ecc-github-agents/core";
import {
  assertDistBuilt,
  createTempDir,
  createTempGitRepo,
  GATEWAY_BIN,
  getE2eTimeoutMs,
  makeSyntheticAnthropicKey,
  makeSyntheticGitHubToken,
  parseLastJsonLine,
  removeDirSafe,
  REPO_ROOT,
  runEccCli,
  startGatewayProcess,
  startLocalOidcServer,
} from "./helpers/harness.mjs";

describe("E2E Local OIDC RS256, Budget Caps, Upstream Faults, Stall Breaker & Zero-Secret Logs (AC-W2B-03)", () => {
  let oidc;
  const dirsToClean = [];
  const gatewaysToStop = [];

  const trackDir = (d) => {
    dirsToClean.push(d);
    return d;
  };
  const trackGateway = (gw) => {
    gatewaysToStop.push(gw);
    return gw;
  };

  before(async () => {
    assertDistBuilt();
    oidc = await startLocalOidcServer({
      defaultRepo: "example/repo-a",
      defaultWorkflowRef:
        "example/repo-a/.github/workflows/ci.yml@refs/heads/main",
    });
  });

  after(async () => {
    for (const gw of gatewaysToStop.splice(0)) {
      await gw.stop();
    }
    if (oidc) {
      await oidc.close();
    }
    for (const d of dirsToClean.splice(0)) {
      removeDirSafe(d);
    }
  });

  it("verifies RS256 JWKS auth (200/401/403), 0o600 JSONL ledger, EC-06 502 audit row, and repo-scoped /v1/ledger/summary", async () => {
    const gw = trackGateway(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/repo-a,example/repo-b",
        allowedWorkflows: "example/repo-a/.github/workflows/ci.yml,example/repo-b/.github/workflows/ci.yml",
        scenario: {
          responses: [
            {
              matchAgent: "planner",
              content: JSON.stringify({ markdown: "## Valid Plan" }),
              inputTokens: 100,
              outputTokens: 50,
              costUsd: 0.0125,
            },
            {
              matchAgent: "fault-agent",
              malformed: true,
            },
          ],
        },
      }),
    );

    const payload = {
      runId: "oidc-test-1",
      agent: "planner",
      tier: "standard",
      maxBudgetUsd: 1.0,
      messages: [{ role: "user", content: "Hello" }],
    };

    const callComplete = (token, body = payload) =>
      fetch(`${gw.baseUrl}/v1/complete`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

    // Valid RS256 JWT -> 200
    const validTokenA = await oidc.signToken();
    const okRes = await callComplete(validTokenA);
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.costUsd, 0.0125);

    // alg: none -> 401
    assert.equal((await callComplete(oidc.signAlgNoneToken())).status, 401);

    // Expired token -> 401
    const expiredToken = await oidc.signToken({}, { expOffsetSeconds: -120 });
    assert.equal((await callComplete(expiredToken)).status, 401);

    // Wrong audience -> 401
    const wrongAudToken = await oidc.signToken({}, { audience: "wrong-aud" });
    assert.equal((await callComplete(wrongAudToken)).status, 401);

    // Wrong issuer -> 401
    const wrongIssToken = await oidc.signToken(
      {},
      { issuer: "https://evil.example.com" },
    );
    assert.equal((await callComplete(wrongIssToken)).status, 401);

    // Unlisted repository -> 403
    const unlistedRepoToken = await oidc.signToken({
      repository: "evil/unlisted-repo",
      job_workflow_ref:
        "evil/unlisted-repo/.github/workflows/ci.yml@refs/heads/main",
    });
    assert.equal((await callComplete(unlistedRepoToken)).status, 403);

    // Disallowed workflow ref -> 403
    const badWorkflowToken = await oidc.signToken({
      repository: "example/repo-a",
      job_workflow_ref:
        "example/repo-a/.github/workflows/untrusted.yml@refs/heads/main",
    });
    assert.equal((await callComplete(badWorkflowToken)).status, 403);

    // EC-06: Malformed upstream response -> 502 + upstream_error JSONL ledger row
    const faultRes = await callComplete(validTokenA, {
      ...payload,
      runId: "oidc-fault-1",
      agent: "fault-agent",
    });
    assert.equal(faultRes.status, 502);
    const faultJson = await faultRes.json();
    assert.equal(faultJson.error.code, "INVALID_UPSTREAM_RESPONSE");

    // Verify 0o600 ledger contains both ok and upstream_error rows
    const st = fs.statSync(gw.ledgerPath);
    assert.equal(st.mode & 0o777, 0o600);
    const rows = fs
      .readFileSync(gw.ledgerPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => StateStoreLedgerRowSchema.parse(JSON.parse(l)));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, "ok");
    assert.equal(rows[1].status, "upstream_error");

    // Caller-repo scoping on GET /v1/ledger/summary
    const sumA = await fetch(`${gw.baseUrl}/v1/ledger/summary`, {
      headers: { authorization: `Bearer ${validTokenA}` },
    });
    assert.equal(sumA.status, 200);
    const sumABody = await sumA.json();
    assert.equal(sumABody.totalCostUsd, 0.0125);
    assert.equal(sumABody.runCount, 2);

    const validTokenB = await oidc.signToken({
      repository: "example/repo-b",
      job_workflow_ref:
        "example/repo-b/.github/workflows/ci.yml@refs/heads/main",
    });
    const sumB = await fetch(`${gw.baseUrl}/v1/ledger/summary`, {
      headers: { authorization: `Bearer ${validTokenB}` },
    });
    assert.equal(sumB.status, 200);
    const sumBBody = await sumB.json();
    assert.equal(sumBBody.totalCostUsd, 0);
    assert.equal(sumBBody.runCount, 0);
  });

  it("refuses dev-loopback startup under GITHUB_ACTIONS=true without binding any port (EC-04)", () => {
    const tmpDir = trackDir(createTempDir("ecc-e2e-dev-block-"));
    const childEnv = {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: "0123456789abcdef0123456789abcdef0123456789abcdef",
      GATEWAY_PROVIDER: "mock",
      GATEWAY_LEDGER_PATH: path.join(tmpDir, "usage.jsonl"),
    };
    delete childEnv.NODE_TEST_CONTEXT;

    const res = spawnSync(process.execPath, [GATEWAY_BIN], {
      cwd: REPO_ROOT,
      env: childEnv,
      encoding: "utf8",
      shell: false,
      timeout: getE2eTimeoutMs(),
    });
    assert.equal(res.status, 1);
    assert.ok(!res.stdout.includes("gateway_listening"));
    assert.match(`${res.stdout}\n${res.stderr}`, /UNSAFE_DEV_LOOPBACK/);
  });

  it("enforces 402 BUDGET_EXCEEDED with partial telemetry flush and build-fix errorHash stall/max-attempts breakers", async () => {
    const repo = createTempGitRepo({
      "package.json": '{"name":"budget-app","type":"module"}\n',
      "src/app.mjs": "export const value = 1;\n",
    });
    trackDir(repo.dir);
    const outDir = trackDir(createTempDir("ecc-e2e-budget-out-"));

    const gw = trackGateway(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/repo-a",
        dailyUsdCap: 0.5,
        scenario: {
          responses: [
            {
              matchAgent: "planner",
              content: JSON.stringify({ markdown: "## First Plan" }),
              inputTokens: 100,
              outputTokens: 50,
              costUsd: 0.35,
            },
            {
              matchAgent: "build-error-resolver",
              content: JSON.stringify({
                files: [
                  {
                    path: "src/app.mjs",
                    content: "export const value = 2;\n",
                  },
                ],
              }),
              inputTokens: 80,
              outputTokens: 40,
              costUsd: 0.005,
            },
          ],
        },
      }),
    );

    const token = await oidc.signToken();
    const cliEnv = {
      LLM_GATEWAY_URL: gw.baseUrl,
      LLM_GATEWAY_OIDC_TOKEN: token,
      ECC_RUN_ID: "budget-run-1",
      ECC_MAX_BUDGET_USD: "0.50",
    };

    const issuePath = path.join(outDir, "issue.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({
        number: 11,
        title: "Test budget cap",
        body: "First call spends 0.35 (<= 0.50 cap), second call must get 402 with spentUsd >= 0.35.",
      }),
      "utf8",
    );

    // First call succeeds (spends 0.35 <= 0.50 cap)
    const firstPlan = await runEccCli(
      [
        "plan",
        "--repo",
        repo.dir,
        "--issue-json",
        issuePath,
        "--out-plan",
        path.join(outDir, "plan-1.json"),
        "--out-telemetry",
        path.join(outDir, "tel-1.json"),
      ],
      { env: cliEnv },
    );
    assert.equal(firstPlan.status, 0, firstPlan.stderr);

    // Second call hits 402 BUDGET_EXCEEDED -> exits 1 and flushes partial telemetry with budgetExceeded: true & spentUsd >= 0.35
    const tel2Path = path.join(outDir, "tel-2.json");
    const secondPlan = await runEccCli(
      [
        "plan",
        "--repo",
        repo.dir,
        "--issue-json",
        issuePath,
        "--out-plan",
        path.join(outDir, "plan-2.json"),
        "--out-telemetry",
        tel2Path,
      ],
      { env: cliEnv },
    );
    assert.equal(secondPlan.status, 1);
    assert.match(secondPlan.stderr, /BUDGET_EXCEEDED/);
    const tel2 = TelemetrySummarySchema.parse(
      JSON.parse(fs.readFileSync(tel2Path, "utf8")),
    );
    assert.equal(tel2.budgetExceeded, true);
    assert.ok(
      tel2.totalCostUsd >= 0.35,
      `Expected partial telemetry totalCostUsd >= 0.35 from 402 budget.spentUsd, got ${tel2.totalCostUsd}`,
    );

    // Build-fix stall breaker & max-attempts breaker on fresh budget gateway
    const gwHeal = trackGateway(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/repo-a",
        scenario: {
          responses: [
            {
              matchAgent: "build-error-resolver",
              content: JSON.stringify({
                files: [
                  {
                    path: "src/app.mjs",
                    content: "export const value = 2;\n",
                  },
                ],
              }),
              inputTokens: 60,
              outputTokens: 30,
              costUsd: 0.002,
            },
          ],
        },
      }),
    );

    const log1 = path.join(outDir, "fail-1.log");
    const log2 = path.join(outDir, "fail-2.log");
    fs.writeFileSync(
      log1,
      "2026-12-26T21:00:01.111Z pid=12345 /tmp/run-aaa/build.ts Error TS2322 in 412ms\n",
      "utf8",
    );
    fs.writeFileSync(
      log2,
      "2026-12-26T21:05:59.999Z pid=98765 /tmp/run-bbb/build.ts Error TS2322 in 987ms\n",
      "utf8",
    );

    const healEnv = {
      LLM_GATEWAY_URL: gwHeal.baseUrl,
      LLM_GATEWAY_OIDC_TOKEN: token,
      ECC_RUN_ID: "heal-run-1",
    };

    const heal1 = await runEccCli(
      [
        "build-fix",
        "--repo",
        repo.dir,
        "--failure-log",
        log1,
        "--out-telemetry",
        path.join(outDir, "tel-heal-1.json"),
        "--attempt",
        "1",
        "--max-attempts",
        "3",
      ],
      { env: healEnv },
    );
    assert.equal(heal1.status, 0, heal1.stderr);
    const h1 = parseLastJsonLine(heal1.stdout);
    assert.equal(h1.ok, true);
    assert.equal(h1.stalled, false);

    const ledgerRowsBeforeStall = fs
      .readFileSync(gwHeal.ledgerPath, "utf8")
      .trim()
      .split("\n").length;
    assert.equal(ledgerRowsBeforeStall, 1);

    // Same root-cause error (different timestamp/PID/tmp/duration) triggers stall breaker with ZERO extra gateway calls
    const heal2 = await runEccCli(
      [
        "build-fix",
        "--repo",
        repo.dir,
        "--failure-log",
        log2,
        "--out-telemetry",
        path.join(outDir, "tel-heal-2.json"),
        "--attempt",
        "2",
        "--max-attempts",
        "3",
        "--previous-error-hash",
        h1.errorHash,
      ],
      { env: healEnv },
    );
    assert.equal(heal2.status, 0, heal2.stderr);
    const h2 = parseLastJsonLine(heal2.stdout);
    assert.equal(h2.ok, false);
    assert.equal(h2.needsHuman, true);
    assert.equal(h2.stalled, true);
    assert.equal(h2.reason, "IDENTICAL_ERROR_HASH_STALL");
    assert.equal(h2.errorHash, h1.errorHash);

    // Attempt > 3 escalates without calling gateway
    const heal4 = await runEccCli(
      [
        "build-fix",
        "--repo",
        repo.dir,
        "--failure-log",
        log2,
        "--out-telemetry",
        path.join(outDir, "tel-heal-4.json"),
        "--attempt",
        "4",
        "--max-attempts",
        "3",
      ],
      { env: healEnv },
    );
    assert.equal(heal4.status, 0, heal4.stderr);
    const h4 = parseLastJsonLine(heal4.stdout);
    assert.equal(h4.ok, false);
    assert.equal(h4.needsHuman, true);
    assert.equal(h4.reason, "MAX_ATTEMPTS_EXCEEDED");

    const ledgerRowsAfterStall = fs
      .readFileSync(gwHeal.ledgerPath, "utf8")
      .trim()
      .split("\n").length;
    assert.equal(
      ledgerRowsAfterStall,
      1,
      "Stall and max-attempt breakers must not invoke gateway",
    );
  });

  it("redacts outbound synthetic credentials before mock upstream and logs zero secrets", async () => {
    const ghToken = makeSyntheticGitHubToken();
    const antKey = makeSyntheticAnthropicKey();

    const gw = trackGateway(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/repo-a",
        enableCapture: true,
        scenario: {
          responses: [
            {
              matchAgent: "planner",
              content: "Sanitized reply",
              inputTokens: 90,
              outputTokens: 30,
              costUsd: 0.001,
            },
          ],
        },
      }),
    );

    const token = await oidc.signToken();
    const res = await fetch(`${gw.baseUrl}/v1/complete`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        runId: "redact-e2e-1",
        agent: "planner",
        tier: "fast",
        maxBudgetUsd: 1.0,
        messages: [
          {
            role: "user",
            content: `Leak check gh=${ghToken} anthropic=${antKey}`,
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.redactionCount >= 2);

    const captured = fs.readFileSync(gw.capturePath, "utf8");
    assert.ok(!captured.includes(ghToken), "Raw GitHub token must not reach upstream");
    assert.ok(!captured.includes(antKey), "Raw Anthropic key must not reach upstream");
    assert.ok(captured.includes("[REDACTED]"));

    const logs = gw.getLogs();
    const allLogs = `${logs.stdout}\n${logs.stderr}`;
    assert.ok(!allLogs.includes(ghToken), "GitHub token leaked in gateway logs");
    assert.ok(!allLogs.includes(antKey), "Anthropic key leaked in gateway logs");
    assert.ok(!allLogs.includes(token), "OIDC JWT leaked in gateway logs");
  });
});
