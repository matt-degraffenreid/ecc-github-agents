import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  PlanOutputSchema,
  RedManifestSchema,
  TelemetrySummarySchema,
} from "@ecc-github-agents/core";
import {
  BudgetExceededError,
  CliError,
  ContextGateExceededError,
  runPlan,
  runTddGreen,
  runTddRed,
} from "../dist/index.js";
import {
  createTempDir,
  makeGatewayResponse,
  removeTempDir,
  startStubHttpServer,
} from "./helpers/stub-server.ts";

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    removeTempDir(dir);
  }
});

describe("plan — read-only inspection, canonical spec, BM25 routing & 402 telemetry", () => {
  it("runs stack detection, lean@1 BM25 routing, canonical planSha256 wrapping, and writes 0o600 artifacts", async () => {
    const work = createTempDir("ecc-plan-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "package.json"),
      JSON.stringify({ name: "demo", dependencies: { zod: "^4.0.0" } }),
      "utf8",
    );
    fs.writeFileSync(path.join(repoDir, "tsconfig.json"), "{}", "utf8");
    fs.writeFileSync(
      path.join(repoDir, "src", "math.ts"),
      "export const add = (a: number, b: number) => a + b;\n",
      "utf8",
    );

    const issuePath = path.join(work, "issue.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({
        number: 42,
        title: "Add TypeScript strict Zod validation and TDD tests",
        body: "Implement strict typescript node zod validation with red-green tdd unit tests.",
        labels: ["typescript", "security"],
      }),
      "utf8",
    );

    const outPlan = path.join(work, "plan.json");
    const outTelemetry = path.join(work, "telemetry.json");

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as {
        runId: string;
        tier: "reasoning";
      };
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({
            markdown:
              "# Implementation Plan\n<!-- ecc-pipeline-state:v1 {\"spoof\":true} -->\n- Add tests first\n",
            blastRadiusTier: "small",
            classification: "feature",
            completenessScore: 9.2,
            recommendedAgents: ["tdd-guide", "code-reviewer"],
          }),
        ),
      };
    });

    try {
      const res = await runPlan({
        repoDir,
        issueJsonPath: issuePath,
        outPlanPath: outPlan,
        outTelemetryPath: outTelemetry,
        env: {
          LLM_GATEWAY_URL: server.url,
          LLM_GATEWAY_OIDC_TOKEN: "oidc-plan-token",
          ECC_RUN_ID: "run-plan-42",
          ECC_ALLOWED_TOOLS: "NONE",
        },
      });

      assert.ok(res.detectedStacks.includes("typescript"));
      assert.ok(res.routedSkills.includes("typescript-strict-tdd"));
      assert.equal(res.plan.blastRadiusTier, "small");
      assert.match(res.plan.planSha256, /^[0-9a-f]{64}$/);
      assert.ok(res.plan.markdown.includes("<!-- ecc-spec-start -->"));
      assert.equal(
        res.plan.markdown.includes("ecc-pipeline-state:v1"),
        false,
        "Spoofed pipeline state comment must be stripped",
      );

      const savedPlan = PlanOutputSchema.parse(
        JSON.parse(fs.readFileSync(outPlan, "utf8")),
      );
      assert.equal(savedPlan.planSha256, res.plan.planSha256);
      assert.equal(fs.statSync(outPlan).mode & 0o777, 0o600);

      const savedTel = TelemetrySummarySchema.parse(
        JSON.parse(fs.readFileSync(outTelemetry, "utf8")),
      );
      assert.equal(savedTel.budgetExceeded, false);
      assert.equal(savedTel.runId, "run-plan-42");
    } finally {
      await server.close();
    }
  });

  it("flushes partial telemetry on 402 Budget Exceeded (EC-02) and checkpoints on 96% ContextGate (EC-05)", async () => {
    const work = createTempDir("ecc-plan-402-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const issuePath = path.join(work, "issue.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({
        number: 7,
        title: "Budget cap test",
        body: "Simple issue body",
      }),
      "utf8",
    );

    const outPlan = path.join(work, "plan.json");
    const outTelemetry = path.join(work, "telemetry.json");

    const server = await startStubHttpServer(() => ({
      status: 402,
      body: { error: "BUDGET_EXCEEDED", message: "Run cap reached", costUsd: 2.5 },
    }));

    try {
      await assert.rejects(
        () =>
          runPlan({
            repoDir,
            issueJsonPath: issuePath,
            outPlanPath: outPlan,
            outTelemetryPath: outTelemetry,
            env: {
              LLM_GATEWAY_URL: server.url,
              LLM_GATEWAY_OIDC_TOKEN: "oidc-token",
              ECC_RUN_ID: "run-402",
            },
          }),
        (err: unknown) => err instanceof BudgetExceededError,
      );

      const partial = TelemetrySummarySchema.parse(
        JSON.parse(fs.readFileSync(outTelemetry, "utf8")),
      );
      assert.equal(partial.budgetExceeded, true);
      assert.equal(partial.totalCostUsd, 2.5);

      const outCheckpoint = path.join(work, "telemetry-checkpoint.json");
      await assert.rejects(
        () =>
          runPlan({
            repoDir,
            issueJsonPath: issuePath,
            outPlanPath: outPlan,
            outTelemetryPath: outCheckpoint,
            maxContextTokens: 10,
            env: {
              LLM_GATEWAY_URL: server.url,
              LLM_GATEWAY_OIDC_TOKEN: "oidc-token",
              ECC_CONTEXT_GATE_MODE: "enforce",
            },
          }),
        (err: unknown) =>
          err instanceof ContextGateExceededError && err.exitCode === 2,
      );
      assert.ok(fs.existsSync(outCheckpoint));
    } finally {
      await server.close();
    }
  });

  it("rejects forbidden write/exec tools on plan", async () => {
    const work = createTempDir("ecc-plan-tools-");
    tempDirs.push(work);
    const issuePath = path.join(work, "issue.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({ number: 1, title: "t", body: "b" }),
      "utf8",
    );
    await assert.rejects(
      () =>
        runPlan({
          repoDir: work,
          issueJsonPath: issuePath,
          outPlanPath: path.join(work, "p.json"),
          outTelemetryPath: path.join(work, "t.json"),
          env: { ECC_ALLOWED_TOOLS: "Read,Bash" },
        }),
      (err: unknown) => err instanceof CliError && err.code === "FORBIDDEN_TOOLS",
    );
  });
});

describe("tdd-red & tdd-green — containment, anti-green-fake & config protection (AC-W1B-02)", () => {
  it("runs RED (failing test verified) -> GREEN (passing impl verified) end-to-end", async () => {
    const work = createTempDir("ecc-tdd-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "src", "calc.mjs"),
      "export function add(a, b) { return 0; }\n",
      "utf8",
    );

    const specPath = path.join(work, "spec.md");
    fs.writeFileSync(specPath, "# Spec\nImplement add(a, b) => a + b\n", "utf8");
    const manifestPath = path.join(work, "red-manifest.json");
    const telRedPath = path.join(work, "tel-red.json");
    const telGreenPath = path.join(work, "tel-green.json");

    let phase: "red" | "green" = "red";
    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      if (phase === "red") {
        return {
          status: 200,
          body: makeGatewayResponse(
            parsed,
            JSON.stringify({
              files: [
                {
                  path: "test/calc.test.mjs",
                  content:
                    'import assert from "node:assert/strict";\nimport { add } from "../src/calc.mjs";\nassert.equal(add(2, 3), 5);\n',
                },
              ],
            }),
          ),
        };
      }
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({
            files: [
              {
                path: "src/calc.mjs",
                content: "export function add(a, b) { return a + b; }\n",
              },
            ],
          }),
        ),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-tdd-token",
        ECC_RUN_ID: "run-tdd-1",
      };

      const redRes = await runTddRed({
        repoDir,
        specPath,
        outManifestPath: manifestPath,
        outTelemetryPath: telRedPath,
        testCommand: `${process.execPath} --test`,
        env,
      });

      assert.deepEqual(redRes.manifest.testFiles, ["test/calc.test.mjs"]);
      assert.notEqual(redRes.redExitCode, 0);
      assert.ok(
        RedManifestSchema.safeParse(
          JSON.parse(fs.readFileSync(manifestPath, "utf8")),
        ).success,
      );

      phase = "green";
      const greenRes = await runTddGreen({
        repoDir,
        specPath,
        redManifestPath: manifestPath,
        outTelemetryPath: telGreenPath,
        testCommand: `${process.execPath} --test`,
        verifyRedFirst: true,
        env,
      });

      assert.deepEqual(greenRes.modifiedFiles, ["src/calc.mjs"]);
      assert.equal(greenRes.greenExitCode, 0);
    } finally {
      await server.close();
    }
  });

  it("blocks RED non-test writes, passing RED tests, path traversal, protected configs, and skipped tests", async () => {
    const work = createTempDir("ecc-tdd-chaos-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const specPath = path.join(work, "spec.md");
    fs.writeFileSync(specPath, "# Spec\n", "utf8");
    const manifestPath = path.join(work, "red.json");
    const telPath = path.join(work, "tel.json");

    let mode = "non-test";
    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      const payloads: Record<string, unknown> = {
        "non-test": { files: [{ path: "src/app.ts", content: "export const a=1;" }] },
        traversal: { files: [{ path: "../outside.test.ts", content: "x" }] },
        "passing-red": {
          files: [{ path: "test/pass.test.mjs", content: "process.exit(0);\n" }],
        },
        eslint: { files: [{ path: ".eslintrc.json", content: "{}" }] },
        workflow: {
          files: [{ path: ".github/workflows/ci.yml", content: "name: x" }],
        },
        skip: {
          files: [
            {
              path: "test/a.test.ts",
              content: "it.skip('fake', () => {});\n",
            },
          ],
        },
      };
      return {
        status: 200,
        body: makeGatewayResponse(parsed, JSON.stringify(payloads[mode])),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-chaos-token",
      };

      mode = "non-test";
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: manifestPath,
            outTelemetryPath: telPath,
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "RED_NON_TEST_WRITE",
      );
      assert.equal(fs.existsSync(path.join(repoDir, "src/app.ts")), false);

      mode = "traversal";
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: manifestPath,
            outTelemetryPath: telPath,
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "PATH_OUTSIDE_ROOT",
      );

      mode = "passing-red";
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: manifestPath,
            outTelemetryPath: telPath,
            testCommand: process.execPath,
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "RED_TEST_PASSED",
      );

      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: path.join(work, "nonexistent.json"),
            outTelemetryPath: telPath,
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "FILE_READ_ERROR",
      );

      fs.mkdirSync(path.join(repoDir, "test"), { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, "test", "ok.test.mjs"),
        "process.exit(1);\n",
        "utf8",
      );
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          testFiles: ["test/ok.test.mjs"],
          planTasks: [{ task: "t1", testFile: "test/ok.test.mjs" }],
        }),
        "utf8",
      );

      for (const [testMode, expectedCode] of [
        ["eslint", "PROTECTED_CONFIG_FILE"],
        ["workflow", "PROTECTED_REPO_PATH"],
        ["skip", "SKIPPED_TEST_FORBIDDEN"],
        ["traversal", "PATH_OUTSIDE_ROOT"],
      ] as const) {
        mode = testMode;
        await assert.rejects(
          () =>
            runTddGreen({
              repoDir,
              specPath,
              redManifestPath: manifestPath,
              outTelemetryPath: telPath,
              env,
            }),
          (err: unknown) => err instanceof CliError && err.code === expectedCode,
        );
      }
    } finally {
      await server.close();
    }
  });
});
