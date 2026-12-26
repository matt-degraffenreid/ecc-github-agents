import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  BudgetExceededError,
  CliError,
  ContextGateExceededError,
  runBuildFix,
  runPlan,
  runTddGreen,
  runTddRed,
} from "../dist/index.js";
import {
  createTempDir,
  makeGatewayResponse,
  makeSyntheticGitHubToken,
  removeTempDir,
  startStubHttpServer,
} from "./helpers/stub-server.ts";

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    removeTempDir(dir);
  }
});

describe("build-fix — deterministic errorHash, secret redaction & stall circuit breaker", () => {
  it("redacts secrets, produces identical errorHash across timestamps/PIDs, and trips stall/max-attempts breakers", async () => {
    const work = createTempDir("ecc-heal-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });

    const synthToken = makeSyntheticGitHubToken();
    const log1 = path.join(work, "fail1.log");
    const log2 = path.join(work, "fail2.log");
    fs.writeFileSync(
      log1,
      `2026-12-26T10:00:01Z pid=1111 Error TS2322 at src/a.ts (12ms) token=${synthToken}\n`,
      "utf8",
    );
    fs.writeFileSync(
      log2,
      `2026-12-26T10:05:59Z pid=9999 Error TS2322 at src/a.ts (45ms) token=${synthToken}\n`,
      "utf8",
    );

    const tel1 = path.join(work, "tel1.json");
    const tel2 = path.join(work, "tel2.json");
    const tel3 = path.join(work, "tel3.json");

    let capturedPrompt = "";
    const server = await startStubHttpServer((_req, bodyText) => {
      capturedPrompt = bodyText;
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({
            files: [{ path: "src/a.ts", content: "export const a: number = 1;\n" }],
          }),
        ),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-heal-token",
      };

      const res1 = await runBuildFix({
        repoDir,
        failureLogPath: log1,
        outTelemetryPath: tel1,
        attempt: 1,
        maxAttempts: 3,
        env,
      });

      assert.equal(res1.ok, true);
      assert.equal(res1.needsHuman, false);
      assert.deepEqual(res1.modifiedFiles, ["src/a.ts"]);
      assert.equal(
        capturedPrompt.includes(synthToken),
        false,
        "Secret token must be redacted before calling gateway",
      );
      assert.equal(server.calls.length, 1);

      const res2 = await runBuildFix({
        repoDir,
        failureLogPath: log2,
        outTelemetryPath: tel2,
        attempt: 2,
        maxAttempts: 3,
        previousErrorHash: res1.errorHash,
        env,
      });
      assert.equal(res2.errorHash, res1.errorHash);
      assert.equal(res2.needsHuman, true);
      assert.equal(res2.stalled, true);
      assert.equal(res2.reason, "IDENTICAL_ERROR_HASH_STALL");
      assert.equal(server.calls.length, 1);

      const res3 = await runBuildFix({
        repoDir,
        failureLogPath: log2,
        outTelemetryPath: tel3,
        attempt: 4,
        maxAttempts: 3,
        env,
      });
      assert.equal(res3.needsHuman, true);
      assert.equal(res3.reason, "MAX_ATTEMPTS_EXCEEDED");
      assert.equal(server.calls.length, 1);

      await assert.rejects(
        () =>
          runBuildFix({
            repoDir,
            failureLogPath: path.join(work, "nope.log"),
            outTelemetryPath: tel3,
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "FILE_READ_ERROR",
      );
    } finally {
      await server.close();
    }
  });

  it("handles 402 budget flush across tdd-red, tdd-green, build-fix and error paths (fenced JSON, missing RED test, failed GREEN, unsafe cmd)", async () => {
    const work = createTempDir("ecc-edge-tdd-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "test"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "test", "fail.test.mjs"),
      "process.exit(1);\n",
      "utf8",
    );
    const specPath = path.join(work, "spec.md");
    fs.writeFileSync(specPath, "# Spec\n", "utf8");
    const logPath = path.join(work, "fail.log");
    fs.writeFileSync(logPath, "Build error\n", "utf8");
    const manifestPath = path.join(work, "red.json");
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        testFiles: ["test/fail.test.mjs"],
        planTasks: [{ task: "t1", testFile: "test/fail.test.mjs" }],
      }),
      "utf8",
    );

    let mode: "402" | "fenced" | "bad-json" = "402";
    const server = await startStubHttpServer((_req, bodyText) => {
      if (mode === "402") {
        return {
          status: 402,
          body: { error: "BUDGET_EXCEEDED", costUsd: 0.9 },
        };
      }
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      if (mode === "bad-json") {
        return { status: 200, body: makeGatewayResponse(parsed, "not json at all") };
      }
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          '```json\n{"files":[{"path":"test/fenced.test.mjs","content":"process.exit(1);\\n"}],"planTasks":[{"task":"t","testFile":"test/fenced.test.mjs"}]}\n```',
        ),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-edge-token",
      };

      const telRed402 = path.join(work, "tel-red-402.json");
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "m402.json"),
            outTelemetryPath: telRed402,
            env,
          }),
        (err: unknown) => err instanceof BudgetExceededError,
      );
      assert.equal(JSON.parse(fs.readFileSync(telRed402, "utf8")).budgetExceeded, true);

      const telGreen402 = path.join(work, "tel-green-402.json");
      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: manifestPath,
            outTelemetryPath: telGreen402,
            env,
          }),
        (err: unknown) => err instanceof BudgetExceededError,
      );
      assert.equal(JSON.parse(fs.readFileSync(telGreen402, "utf8")).budgetExceeded, true);

      const telFix402 = path.join(work, "tel-fix-402.json");
      await assert.rejects(
        () =>
          runBuildFix({
            repoDir,
            failureLogPath: logPath,
            outTelemetryPath: telFix402,
            env,
          }),
        (err: unknown) => err instanceof BudgetExceededError,
      );
      assert.equal(JSON.parse(fs.readFileSync(telFix402, "utf8")).budgetExceeded, true);

      mode = "fenced";
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "mf.json"),
            outTelemetryPath: path.join(work, "tf.json"),
            testCommand: "node; rm -rf /",
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "UNSAFE_COMMAND",
      );

      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: manifestPath,
            outTelemetryPath: path.join(work, "tgf.json"),
            testCommand: process.execPath,
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "GREEN_TESTS_FAILED",
      );

      const missingManifest = path.join(work, "missing-red.json");
      fs.writeFileSync(
        missingManifest,
        JSON.stringify({
          testFiles: ["test/does-not-exist.test.mjs"],
          planTasks: [{ task: "t", testFile: "test/does-not-exist.test.mjs" }],
        }),
        "utf8",
      );
      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: missingManifest,
            outTelemetryPath: path.join(work, "tm.json"),
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "RED_TEST_MISSING",
      );

      mode = "bad-json";
      await assert.rejects(
        () =>
          runBuildFix({
            repoDir,
            failureLogPath: logPath,
            outTelemetryPath: path.join(work, "tbad.json"),
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_MODEL_OUTPUT",
      );

      const telRedCg = path.join(work, "tel-red-cg.json");
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "mcg.json"),
            outTelemetryPath: telRedCg,
            maxContextTokens: 5,
            env,
          }),
        (err: unknown) => err instanceof ContextGateExceededError,
      );
      assert.ok(fs.existsSync(telRedCg));

      const telGreenCg = path.join(work, "tel-green-cg.json");
      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: manifestPath,
            outTelemetryPath: telGreenCg,
            maxContextTokens: 5,
            env,
          }),
        (err: unknown) => err instanceof ContextGateExceededError,
      );
      assert.ok(fs.existsSync(telGreenCg));

      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath: path.join(work, "missing-spec.md"),
            outManifestPath: path.join(work, "m.json"),
            outTelemetryPath: path.join(work, "t.json"),
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "FILE_READ_ERROR",
      );

      const badManifest = path.join(work, "bad-manifest.json");
      fs.writeFileSync(badManifest, JSON.stringify({ testFiles: [] }), "utf8");
      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: badManifest,
            outTelemetryPath: path.join(work, "t.json"),
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_RED_MANIFEST",
      );

      fs.writeFileSync(
        path.join(repoDir, "test", "pass-only.test.mjs"),
        "process.exit(0);\n",
        "utf8",
      );
      const passManifest = path.join(work, "pass-manifest.json");
      fs.writeFileSync(
        passManifest,
        JSON.stringify({
          testFiles: ["test/pass-only.test.mjs"],
          planTasks: [{ task: "t", testFile: "test/pass-only.test.mjs" }],
        }),
        "utf8",
      );
      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: passManifest,
            outTelemetryPath: path.join(work, "t.json"),
            testCommand: `"${process.execPath}"`,
            verifyRedFirst: true,
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "RED_TEST_PASSED",
      );

      mode = "fenced";
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "muq.json"),
            outTelemetryPath: path.join(work, "tuq.json"),
            testCommand: 'node "--unterminated',
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "UNSAFE_COMMAND",
      );
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "mno.json"),
            outTelemetryPath: path.join(work, "tno.json"),
            testCommand: "nonexistent-ecc-binary-xyz-999",
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "RED_TEST_EXEC_ERROR",
      );

      const badIssue = path.join(work, "bad-issue.json");
      fs.writeFileSync(badIssue, JSON.stringify({ number: 0 }), "utf8");
      await assert.rejects(
        () =>
          runPlan({
            repoDir,
            issueJsonPath: badIssue,
            outPlanPath: path.join(work, "p.json"),
            outTelemetryPath: path.join(work, "t.json"),
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_ISSUE_INPUT",
      );

      const badJsonIssue = path.join(work, "malformed-issue.json");
      fs.writeFileSync(badJsonIssue, "{bad", "utf8");
      await assert.rejects(
        () =>
          runPlan({
            repoDir,
            issueJsonPath: badJsonIssue,
            outPlanPath: path.join(work, "p.json"),
            outTelemetryPath: path.join(work, "t.json"),
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "INVALID_JSON",
      );

      const symIssue = path.join(work, "sym-issue.json");
      fs.symlinkSync(badIssue, symIssue);
      await assert.rejects(
        () =>
          runPlan({
            repoDir,
            issueJsonPath: symIssue,
            outPlanPath: path.join(work, "p.json"),
            outTelemetryPath: path.join(work, "t.json"),
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
      );

      const goodIssue = path.join(work, "good-issue.json");
      fs.writeFileSync(
        goodIssue,
        JSON.stringify({ number: 2, title: "ok", body: "body" }),
        "utf8",
      );
      await assert.rejects(
        () =>
          runPlan({
            repoDir: path.join(work, "no-such-repo"),
            issueJsonPath: goodIssue,
            outPlanPath: path.join(work, "p.json"),
            outTelemetryPath: path.join(work, "t.json"),
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "INVALID_REPO",
      );
    } finally {
      await server.close();
    }
  });
});
