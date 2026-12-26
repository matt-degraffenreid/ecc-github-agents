import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  DimensionFindingsArtifactSchema,
  extractCanonicalSpec,
  parseMemoryDocument,
  PlanOutputSchema,
  RedManifestSchema,
  StateStoreLedgerRowSchema,
  TelemetrySummarySchema,
  VerdictSchema,
} from "@ecc-github-agents/core";
import {
  assertDistBuilt,
  createTempDir,
  createTempGitRepo,
  parseLastJsonLine,
  removeDirSafe,
  runActionScript,
  runEccCli,
  runGit,
  startGatewayProcess,
  startLocalOidcServer,
} from "./helpers/harness.mjs";

const COMMIT_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

describe("E2E Happy Path — compiled ecc-ci <-> loopback RS256 OIDC gateway (AC-W2B-01)", () => {
  let oidc;
  let gateway;
  let repo;
  let artifactsDir;

  before(async () => {
    assertDistBuilt();
    oidc = await startLocalOidcServer({ defaultRepo: "example/e2e-repo" });
    artifactsDir = createTempDir("ecc-e2e-happy-out-");
    repo = createTempGitRepo({
      "package.json": `${JSON.stringify(
        {
          name: "e2e-sample-app",
          version: "1.0.0",
          type: "module",
          scripts: { test: "node --test" },
        },
        null,
        2,
      )}\n`,
      "src/math.mjs": "export function add(a, b) {\n  return a + b;\n}\n",
    });

    gateway = await startGatewayProcess({
      oidc,
      allowedRepos: "example/e2e-repo",
      scenario: {
        responses: [
          {
            matchAgent: "planner",
            content: JSON.stringify({
              markdown:
                "## RFC Plan\n\nAdd `multiply(a, b)` to `src/math.mjs` with failing RED test first.",
              blastRadiusTier: "small",
              classification: "feature",
              completenessScore: 9,
              recommendedAgents: ["planner", "tdd-guide", "code-reviewer"],
            }),
            inputTokens: 180,
            outputTokens: 90,
            costUsd: 0.0045,
          },
          {
            matchAgent: "tdd-guide",
            content: JSON.stringify({
              files: [
                {
                  path: "test/math.test.mjs",
                  content: [
                    'import assert from "node:assert/strict";',
                    'import { test } from "node:test";',
                    'import { multiply } from "../src/math.mjs";',
                    "",
                    'test("multiply computes product", () => {',
                    "  assert.equal(multiply(3, 4), 12);",
                    "});",
                    "",
                  ].join("\n"),
                },
              ],
              planTasks: [
                {
                  task: "Implement multiply(a, b) in src/math.mjs",
                  testFile: "test/math.test.mjs",
                },
              ],
            }),
            inputTokens: 160,
            outputTokens: 110,
            costUsd: 0.0032,
          },
          {
            matchAgent: "tdd-guide",
            content: JSON.stringify({
              files: [
                {
                  path: "src/math.mjs",
                  content: [
                    "export function add(a, b) {",
                    "  return a + b;",
                    "}",
                    "",
                    "export function multiply(a, b) {",
                    "  return a * b;",
                    "}",
                    "",
                  ].join("\n"),
                },
              ],
            }),
            inputTokens: 210,
            outputTokens: 120,
            costUsd: 0.0041,
          },
          {
            matchAgent: "code-reviewer",
            matchDimension: "code-quality",
            content: JSON.stringify({
              findings: [
                {
                  id: "f-low-1",
                  severity: "LOW",
                  file: "src/math.mjs",
                  line: 5,
                  title: "Consider JSDoc on exported math helpers",
                  evidence: "export function multiply(a, b) {",
                  dimensions: ["code-quality"],
                },
              ],
            }),
            inputTokens: 140,
            outputTokens: 70,
            costUsd: 0.0021,
          },
          {
            matchAgent: "security-reviewer",
            matchDimension: "security",
            content: JSON.stringify({ findings: [] }),
            inputTokens: 120,
            outputTokens: 20,
            costUsd: 0.0012,
          },
          {
            matchAgent: "memory-observer",
            content: JSON.stringify({
              entries: [
                {
                  schemaVersion: "ecc.memory.v1",
                  id: "mem_math_tdd_lesson",
                  scope: "team",
                  trust: "unreviewed",
                  kind: "lesson",
                  title: "Pure math helpers use strict ESM exports",
                  body: "Keep pure domain helpers side-effect free and verified with RED-before-GREEN tests.",
                  sourceCommitSha: COMMIT_SHA,
                },
              ],
            }),
            inputTokens: 150,
            outputTokens: 85,
            costUsd: 0.0015,
          },
        ],
      },
    });
  });

  after(async () => {
    if (gateway) {
      await gateway.stop();
    }
    if (oidc) {
      await oidc.close();
    }
    repo?.cleanup();
    removeDirSafe(artifactsDir);
  });

  it("executes plan -> tdd-red (RED != 0) -> tdd-green (GREEN == 0) -> review -> verify -> memory-compact end-to-end", async () => {
    // Authenticate via real GitHub Actions OIDC token-request protocol (works locally & under GITHUB_ACTIONS=true)
    const baseCliEnv = {
      LLM_GATEWAY_URL: gateway.baseUrl,
      ACTIONS_ID_TOKEN_REQUEST_URL: oidc.requestUrl,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: oidc.requestToken,
      ECC_RUN_ID: "e2e-happy-run-1",
    };

    // 1. PLAN (read-only repo inspection + canonical planSha256)
    const issuePath = path.join(artifactsDir, "issue.json");
    const planOut = path.join(artifactsDir, "plan_output.json");
    const planTelOut = path.join(artifactsDir, "telemetry-plan.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({
        number: 101,
        title: "Add multiply helper",
        body: "Implement multiply(a, b) in src/math.mjs with TDD tests.",
        labels: ["agent:plan"],
        repository: "example/e2e-repo",
      }),
      "utf8",
    );

    const planRes = await runEccCli(
      [
        "plan",
        "--repo",
        repo.dir,
        "--issue-json",
        issuePath,
        "--out-plan",
        planOut,
        "--out-telemetry",
        planTelOut,
      ],
      { env: baseCliEnv },
    );
    assert.equal(
      planRes.status,
      0,
      `plan failed: stdout=${planRes.stdout} stderr=${planRes.stderr}`,
    );

    const plan = PlanOutputSchema.parse(
      JSON.parse(fs.readFileSync(planOut, "utf8")),
    );
    const extractedSpec = extractCanonicalSpec(plan.markdown);
    assert.ok(extractedSpec, "plan markdown must contain canonical spec markers");
    assert.equal(extractedSpec.planSha256, plan.planSha256);

    const planTel = TelemetrySummarySchema.parse(
      JSON.parse(fs.readFileSync(planTelOut, "utf8")),
    );
    assert.equal(planTel.budgetExceeded, false);
    assert.ok(planTel.totalCostUsd > 0);
    assert.equal(
      runGit(repo.dir, ["status", "--porcelain"]),
      "",
      "plan must not modify repository working tree",
    );

    const specFile = path.join(artifactsDir, "spec.md");
    fs.writeFileSync(specFile, extractedSpec.canonicalSpec, "utf8");

    // 2. TDD RED (writes test only, verifies RED != 0, passes host red-proof-gate)
    const redManifestPath = path.join(artifactsDir, "red-manifest.json");
    const redTelOut = path.join(artifactsDir, "telemetry-red.json");
    const redRes = await runEccCli(
      [
        "tdd-red",
        "--repo",
        repo.dir,
        "--spec",
        specFile,
        "--out-manifest",
        redManifestPath,
        "--out-telemetry",
        redTelOut,
        "--test-command",
        "node --test",
      ],
      { env: baseCliEnv },
    );
    assert.equal(
      redRes.status,
      0,
      `tdd-red failed: stdout=${redRes.stdout} stderr=${redRes.stderr}`,
    );
    const redSummary = parseLastJsonLine(redRes.stdout);
    assert.ok(
      typeof redSummary.redExitCode === "number" && redSummary.redExitCode !== 0,
      `Expected non-zero RED exit code, got ${JSON.stringify(redSummary)}`,
    );
    const redManifest = RedManifestSchema.parse(
      JSON.parse(fs.readFileSync(redManifestPath, "utf8")),
    );
    assert.deepEqual(redManifest.testFiles, ["test/math.test.mjs"]);

    // Verify real host composite action script `actions/red-proof-gate/red-proof.mjs` accepts RED state
    const hostRedGate = await runActionScript("actions/red-proof-gate/red-proof.mjs", [
      `--manifest=${redManifestPath}`,
      "--test-command=node --test",
      `--repo=${repo.dir}`,
    ]);
    assert.equal(
      hostRedGate.status,
      0,
      `host red-proof-gate failed: ${hostRedGate.stderr}`,
    );

    // 3. TDD GREEN (refuses invalid manifest, then turns RED test GREEN == 0)
    const badManifestPath = path.join(artifactsDir, "bad-manifest.json");
    fs.writeFileSync(badManifestPath, JSON.stringify({ testFiles: [] }), "utf8");
    const badGreen = await runEccCli(
      [
        "tdd-green",
        "--repo",
        repo.dir,
        "--spec",
        specFile,
        "--red-manifest",
        badManifestPath,
        "--out-telemetry",
        path.join(artifactsDir, "telemetry-bad-green.json"),
      ],
      { env: baseCliEnv },
    );
    assert.equal(badGreen.status, 1, "tdd-green must reject invalid manifest");
    assert.match(badGreen.stderr, /INVALID_RED_MANIFEST/);

    const greenTelOut = path.join(artifactsDir, "telemetry-green.json");
    const greenRes = await runEccCli(
      [
        "tdd-green",
        "--repo",
        repo.dir,
        "--spec",
        specFile,
        "--red-manifest",
        redManifestPath,
        "--out-telemetry",
        greenTelOut,
        "--verify-red-first",
        "--test-command",
        "node --test",
      ],
      { env: baseCliEnv },
    );
    assert.equal(
      greenRes.status,
      0,
      `tdd-green failed: stdout=${greenRes.stdout} stderr=${greenRes.stderr}`,
    );
    const greenSummary = parseLastJsonLine(greenRes.stdout);
    assert.equal(greenSummary.greenExitCode, 0);

    // Verify real host composite action script `actions/config-protection-guard/guard.mjs` passes
    const hostConfigGuard = await runActionScript(
      "actions/config-protection-guard/guard.mjs",
      [`--base-sha=${repo.baseSha}`, `--repo=${repo.dir}`],
    );
    assert.equal(
      hostConfigGuard.status,
      0,
      `host config-protection-guard failed: ${hostConfigGuard.stderr}`,
    );

    // 4. REVIEW DIMENSIONS + VERIFY FINDINGS (zero tools, CLEAN verdict, never APPROVE)
    const diffText = runGit(repo.dir, ["diff", "HEAD"]);
    const barrierDir = path.join(artifactsDir, "barrier");
    fs.mkdirSync(path.join(barrierDir, "review-findings-code-quality"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(barrierDir, "review-findings-security"), {
      recursive: true,
    });

    const contextPath = path.join(barrierDir, "context.json");
    fs.writeFileSync(
      contextPath,
      JSON.stringify({
        prNumber: 101,
        baseSha: repo.baseSha,
        headSha: COMMIT_SHA,
        repository: "example/e2e-repo",
        changedFiles: ["src/math.mjs", "test/math.test.mjs"],
        diff: diffText,
        expectedDimensions: [
          { key: "code-quality", label: "Code Quality", agent: "code-reviewer" },
          { key: "security", label: "Security", agent: "security-reviewer" },
        ],
      }),
      "utf8",
    );

    for (const [dim, agent] of [
      ["code-quality", "code-reviewer"],
      ["security", "security-reviewer"],
    ]) {
      const dimOut = path.join(
        barrierDir,
        `review-findings-${dim}`,
        "findings.json",
      );
      const revRes = await runEccCli(
        [
          "review-dimension",
          "--context",
          contextPath,
          "--rules-dir",
          repo.dir,
          "--dimension",
          dim,
          "--agent",
          agent,
          "--out",
          dimOut,
        ],
        { env: { ...baseCliEnv, ECC_ALLOWED_TOOLS: "NONE" } },
      );
      assert.equal(
        revRes.status,
        0,
        `review-dimension(${dim}) failed: ${revRes.stderr}`,
      );
      const artifact = DimensionFindingsArtifactSchema.parse(
        JSON.parse(fs.readFileSync(dimOut, "utf8")),
      );
      assert.equal(artifact.ok, true);
    }

    const verdictPath = path.join(barrierDir, "verdict.json");
    const verRes = await runEccCli(
      ["verify-findings", "--barrier-dir", barrierDir, "--out", verdictPath],
      { env: { ...baseCliEnv, ECC_ALLOWED_TOOLS: "NONE" } },
    );
    assert.equal(verRes.status, 0, `verify-findings failed: ${verRes.stderr}`);
    const verdict = VerdictSchema.parse(
      JSON.parse(fs.readFileSync(verdictPath, "utf8")),
    );
    assert.equal(verdict.verdict, "CLEAN");
    assert.equal(verdict.incomplete, false);
    assert.equal(verdict.blocking.length, 0);
    assert.equal(verdict.advisory.length, 1);

    // 5. MEMORY COMPACT (ecc.memory.v1 + trust: unreviewed)
    const diffPath = path.join(artifactsDir, "merge.diff");
    fs.writeFileSync(diffPath, diffText, "utf8");
    const memoryDir = path.join(repo.dir, ".ecc/memory/team");
    const memRes = await runEccCli(
      [
        "memory-compact",
        "--diff",
        diffPath,
        "--memory-dir",
        memoryDir,
        "--enforce-schema",
        "ecc.memory.v1",
        "--commit-sha",
        COMMIT_SHA,
      ],
      { env: baseCliEnv },
    );
    assert.equal(memRes.status, 0, `memory-compact failed: ${memRes.stderr}`);

    const memFile = path.join(memoryDir, "mem_math_tdd_lesson.md");
    assert.ok(fs.existsSync(memFile), "Expected compacted memory file on disk");
    const parsedMem = parseMemoryDocument(fs.readFileSync(memFile, "utf8"));
    assert.equal(parsedMem.ok, true);
    if (parsedMem.ok) {
      assert.equal(parsedMem.data.schemaVersion, "ecc.memory.v1");
      assert.equal(parsedMem.data.scope, "team");
      assert.equal(parsedMem.data.trust, "unreviewed");
      assert.equal(parsedMem.data.sourceCommitSha, COMMIT_SHA);
    }

    // 6. Verify 0o600 JSONL usage ledger captured all 6 real gateway calls
    const ledgerStat = fs.statSync(gateway.ledgerPath);
    assert.equal(ledgerStat.mode & 0o777, 0o600);
    const ledgerRows = fs
      .readFileSync(gateway.ledgerPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => StateStoreLedgerRowSchema.parse(JSON.parse(line)));
    assert.equal(ledgerRows.length, 6);
    assert.ok(ledgerRows.every((row) => row.repository === "example/e2e-repo"));
  });
});
