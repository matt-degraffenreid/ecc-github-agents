import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as sdk from "../dist/index.js";
import { CLI_VERSION, runCli } from "../dist/index.js";
import {
  createTempDir,
  makeGatewayResponse,
  removeTempDir,
  startStubHttpServer,
} from "./helpers/stub-server.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "../dist/bin/ecc-ci.js");
const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    removeTempDir(dir);
  }
});

function createBufferStream(): {
  stream: { write(chunk: string): void };
  text(): string;
} {
  let buf = "";
  return {
    stream: {
      write(chunk: string) {
        buf += chunk;
      },
    },
    text: () => buf,
  };
}

describe("ecc-ci CLI binary & ESM SDK contract (AC-W1B-01)", () => {
  it("exports all required programmatic ESM SDK symbols", () => {
    const requiredExports = [
      "runStaticGates",
      "runPlan",
      "runTddRed",
      "runTddGreen",
      "runBuildFix",
      "runReviewDimension",
      "runVerifyFindings",
      "runMemoryCompact",
      "runInit",
      "GatewayClient",
      "EccAssetLoader",
      "ContextGate",
      "runCli",
    ] as const;

    for (const key of requiredExports) {
      assert.ok(key in sdk, `Missing SDK export: ${key}`);
    }
  });

  it("compiled binary --help lists all 9 subcommands, supports --version, leading ecc-ci token, and exits 2 on bad args", () => {
    const help = spawnSync(process.execPath, [BIN_PATH, "--help"], {
      encoding: "utf8",
    });
    assert.equal(help.status, 0);
    for (const cmd of [
      "static-gates",
      "plan",
      "tdd-red",
      "tdd-green",
      "build-fix",
      "review-dimension",
      "verify-findings",
      "memory-compact",
      "init",
    ]) {
      assert.ok(help.stdout.includes(cmd), `Help missing subcommand ${cmd}`);
    }

    // Transparent leading "ecc-ci" token shift (OCI container parity)
    const ver = spawnSync(process.execPath, [BIN_PATH, "ecc-ci", "--version"], {
      encoding: "utf8",
    });
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), CLI_VERSION);

    // Zero args -> exit 2
    const empty = spawnSync(process.execPath, [BIN_PATH], { encoding: "utf8" });
    assert.equal(empty.status, 2);

    // Unknown flag -> exit 2
    const badFlag = spawnSync(
      process.execPath,
      [BIN_PATH, "static-gates", "--unknown-flag"],
      { encoding: "utf8" },
    );
    assert.equal(badFlag.status, 2);
    const errPayload = JSON.parse(badFlag.stderr.trim()) as {
      error: boolean;
      code: string;
    };
    assert.equal(errPayload.error, true);
    assert.equal(errPayload.code, "INVALID_ARGS");

    // Unknown subcommand -> exit 2
    const badCmd = spawnSync(process.execPath, [BIN_PATH, "nope"], {
      encoding: "utf8",
    });
    assert.equal(badCmd.status, 2);
  });

  it("dispatches all 9 subcommands via runCli cleanly against loopback stub server", async () => {
    const work = createTempDir("ecc-cli-dispatch-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "app.ts"), "export const v = 1;\n", "utf8");

    const issuePath = path.join(work, "issue.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({ number: 10, title: "CLI test", body: "Test all commands" }),
      "utf8",
    );
    const specPath = path.join(work, "spec.md");
    fs.writeFileSync(specPath, "# Spec\n", "utf8");
    const failLogPath = path.join(work, "fail.log");
    fs.writeFileSync(failLogPath, "Error: build failed\n", "utf8");
    const rulesDir = path.join(work, "rules");
    fs.mkdirSync(rulesDir, { recursive: true });
    const barrierDir = path.join(work, "barrier");
    fs.mkdirSync(barrierDir, { recursive: true });
    const contextPath = path.join(barrierDir, "context.json");
    fs.writeFileSync(
      contextPath,
      JSON.stringify({
        changedFiles: ["src/app.ts"],
        diff: "+export const v = 1;\n",
        expectedDimensions: ["code-quality"],
      }),
      "utf8",
    );
    const diffPath = path.join(work, "commit.diff");
    fs.writeFileSync(diffPath, "   \n", "utf8");

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as {
        runId: string;
        agent: string;
        tier: "standard";
      };
      if (parsed.agent === "planner") {
        return {
          status: 200,
          body: makeGatewayResponse(parsed, "# Simple Plan\n- Step 1\n"),
        };
      }
      if (parsed.agent === "tdd-guide") {
        return {
          status: 200,
          body: makeGatewayResponse(
            parsed,
            JSON.stringify({
              files: [
                {
                  path: "test/app.test.ts",
                  content: "export const tested = true;\n",
                },
              ],
            }),
          ),
        };
      }
      if (parsed.agent === "build-error-resolver") {
        return {
          status: 200,
          body: makeGatewayResponse(
            parsed,
            JSON.stringify({
              files: [{ path: "src/app.ts", content: "export const v = 2;\n" }],
            }),
          ),
        };
      }
      return {
        status: 200,
        body: makeGatewayResponse(parsed, JSON.stringify({ findings: [] })),
      };
    });

    const env = {
      LLM_GATEWAY_URL: server.url,
      LLM_GATEWAY_OIDC_TOKEN: "oidc-cli-token",
      ECC_RUN_ID: "cli-dispatch-run",
    };

    const exec = async (args: string[]) => {
      const out = createBufferStream();
      const err = createBufferStream();
      const code = await runCli(args, {
        stdout: out.stream,
        stderr: err.stream,
        env,
      });
      return { code, stdout: out.text(), stderr: err.text() };
    };

    try {
      // 1. init + 2. static-gates (--json and text)
      const consumerDir = path.join(work, "consumer");
      const initRes = await exec([
        "init",
        "--target",
        consumerDir,
        "--preset",
        "full",
        "--ref",
        "fedcba9876543210fedcba9876543210fedcba98",
      ]);
      assert.equal(initRes.code, 0, initRes.stderr);

      const gateJson = await exec(["static-gates", "--repo", consumerDir, "--json"]);
      assert.equal(gateJson.code, 0, gateJson.stderr);
      assert.equal(JSON.parse(gateJson.stdout).violationCount, 0);

      const gateText = await exec(["static-gates", "--repo", consumerDir]);
      assert.equal(gateText.code, 0);
      assert.match(gateText.stdout, /STATIC_GATES_OK/);

      // 3. plan
      const planRes = await exec([
        "plan",
        "--repo",
        repoDir,
        "--issue-json",
        issuePath,
        "--out-plan",
        path.join(work, "plan.json"),
        "--out-telemetry",
        path.join(work, "plan-tel.json"),
      ]);
      assert.equal(planRes.code, 0, planRes.stderr);

      // 4. tdd-red
      const manifestPath = path.join(work, "red-manifest.json");
      const redRes = await exec([
        "tdd-red",
        "--repo",
        repoDir,
        "--spec",
        specPath,
        "--out-manifest",
        manifestPath,
        "--out-telemetry",
        path.join(work, "red-tel.json"),
      ]);
      assert.equal(redRes.code, 0, redRes.stderr);

      // 5. tdd-green
      const greenRes = await exec([
        "tdd-green",
        "--repo",
        repoDir,
        "--spec",
        specPath,
        "--red-manifest",
        manifestPath,
        "--out-telemetry",
        path.join(work, "green-tel.json"),
      ]);
      assert.equal(greenRes.code, 0, greenRes.stderr);

      // 6. build-fix
      const fixRes = await exec([
        "build-fix",
        "--repo",
        repoDir,
        "--failure-log",
        failLogPath,
        "--out-telemetry",
        path.join(work, "fix-tel.json"),
        "--attempt",
        "1",
        "--max-attempts",
        "3",
      ]);
      assert.equal(fixRes.code, 0, fixRes.stderr);

      // 7. review-dimension
      const revRes = await exec([
        "review-dimension",
        "--context",
        contextPath,
        "--rules-dir",
        rulesDir,
        "--dimension",
        "code-quality",
        "--out",
        path.join(barrierDir, "code-quality.json"),
      ]);
      assert.equal(revRes.code, 0, revRes.stderr);

      // 8. verify-findings
      const verRes = await exec([
        "verify-findings",
        "--barrier-dir",
        barrierDir,
        "--out",
        path.join(work, "verdict.json"),
      ]);
      assert.equal(verRes.code, 0, verRes.stderr);
      assert.equal(JSON.parse(verRes.stdout).verdict, "CLEAN");

      // 9. memory-compact
      const memRes = await exec([
        "memory-compact",
        "--diff",
        diffPath,
        "--memory-dir",
        path.join(work, "mem"),
        "--enforce-schema",
        "ecc.memory.v1",
        "--commit-sha",
        "0123456789abcdef0123456789abcdef01234567",
      ]);
      assert.equal(memRes.code, 0, memRes.stderr);

      // Missing required flag -> exit 2
      const missingFlag = await exec(["plan", "--repo", repoDir]);
      assert.equal(missingFlag.code, 2);

      // Subcommand --help -> exit 0
      const subHelp = await exec(["plan", "--help"]);
      assert.equal(subHelp.code, 0);

      // static-gates failure prints file:line:rule and exits 1
      const badRepo = path.join(work, "bad-repo");
      fs.mkdirSync(path.join(badRepo, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(badRepo, "src", "x.ts"),
        `export const s = "a\u202Eb";\n`,
        "utf8",
      );
      const gateFail = await exec(["static-gates", "--repo", badRepo]);
      assert.equal(gateFail.code, 1);
      assert.match(gateFail.stdout, /UNICODE_UNSAFE_CHAR/);

      // build-fix invalid --attempt -> exit 2
      const badAttempt = await exec([
        "build-fix",
        "--repo",
        repoDir,
        "--failure-log",
        failLogPath,
        "--out-telemetry",
        path.join(work, "x.json"),
        "--attempt",
        "abc",
      ]);
      assert.equal(badAttempt.code, 2);

      // init --out-dir --dry-run and missing --target -> exit 2
      const initDry = await exec([
        "init",
        "--out-dir",
        path.join(work, "dry-consumer"),
        "--preset",
        "minimal",
        "--dry-run",
      ]);
      assert.equal(initDry.code, 0);
      const initNoTarget = await exec(["init", "--preset", "minimal"]);
      assert.equal(initNoTarget.code, 2);

      // memory-compact missing --diff -> exit 2
      const memNoDiff = await exec([
        "memory-compact",
        "--memory-dir",
        path.join(work, "mem"),
      ]);
      assert.equal(memNoDiff.code, 2);

      // CLI error exits 1 with sanitized stderr JSON
      const revFail = await exec([
        "review-dimension",
        "--context",
        path.join(work, "missing-ctx.json"),
        "--rules-dir",
        rulesDir,
        "--dimension",
        "security",
        "--agent",
        "security-reviewer",
        "--out",
        path.join(work, "rev-fail.json"),
      ]);
      assert.equal(revFail.code, 1);
      assert.equal(JSON.parse(revFail.stderr.trim()).error, true);

      // static-gates --diff and --changed-files via CLI
      const skipDiff = path.join(work, "skip.diff");
      fs.writeFileSync(skipDiff, "+it.skip('no', () => {});\n", "utf8");
      const gateDiff = await exec([
        "static-gates",
        "--repo",
        repoDir,
        "--diff",
        skipDiff,
        "--changed-files",
        "src/app.ts",
      ]);
      assert.equal(gateDiff.code, 1);
      assert.match(gateDiff.stdout, /SKIPPED_TEST_FORBIDDEN/);

      // build-fix stall via --previous-error-hash & memory-compact --input alias
      const fixHash = JSON.parse(fixRes.stdout).errorHash as string;
      const fixStall = await exec([
        "build-fix",
        "--repo",
        repoDir,
        "--failure-log",
        failLogPath,
        "--out-telemetry",
        path.join(work, "fix-stall-tel.json"),
        "--previous-error-hash",
        fixHash,
      ]);
      assert.equal(fixStall.code, 0);
      assert.equal(JSON.parse(fixStall.stdout).needsHuman, true);

      const memInputAlias = await exec([
        "memory-compact",
        "--input",
        diffPath,
        "--memory-dir",
        path.join(work, "mem"),
        "--commit-sha",
        "0123456789abcdef0123456789abcdef01234567",
        "--out-telemetry",
        path.join(work, "mem-tel.json"),
      ]);
      assert.equal(memInputAlias.code, 0);

      // init with explicit --owner, --image, --gateway-url, --force
      const initFullOpts = await exec([
        "init",
        "--target",
        consumerDir,
        "--preset",
        "review-only",
        "--owner",
        "example-org",
        "--ref",
        "fedcba9876543210fedcba9876543210fedcba98",
        "--image",
        `ghcr.io/example-org/ecc-ci-runner@sha256:${"c".repeat(64)}`,
        "--gateway-url",
        "https://gateway.example.com",
        "--force",
      ]);
      assert.equal(initFullOpts.code, 0, initFullOpts.stderr);
    } finally {
      await server.close();
    }
  });
});
