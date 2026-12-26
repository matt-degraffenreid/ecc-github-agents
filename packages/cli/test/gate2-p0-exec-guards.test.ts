import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  CliError,
  runTddRed,
  runTestCommand,
  scrubChildTestEnv,
} from "../dist/index.js";
import {
  createTempDir,
  makeGatewayResponse,
  makeSyntheticAnthropicKey,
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

describe("Gate 2 P0 regressions — credential scrubbing, CLI flag injection & signal fail-closed", () => {
  it("scrubs OIDC/GitHub/cloud/secret env vars from child test processes while keeping benign vars", () => {
    const work = createTempDir("ecc-g2-env-");
    tempDirs.push(work);
    const probeTest = path.join(work, "test", "env.test.mjs");
    const leakOut = path.join(work, "seen-env.json");
    fs.mkdirSync(path.dirname(probeTest), { recursive: true });

    const synthGh = makeSyntheticGitHubToken();
    const synthAnth = makeSyntheticAnthropicKey();
    const scrubbed = scrubChildTestEnv({
      PATH: "/usr/bin",
      ECC_SAFE_FLAG: "ok",
      LLM_GATEWAY_OIDC_TOKEN: "secret-oidc",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req-tok",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example.com",
      ECC_DEV_LOOPBACK_TOKEN: "dev-tok",
      GITHUB_TOKEN: synthGh,
      GH_TOKEN: synthGh,
      NPM_TOKEN: "npm-tok",
      ANTHROPIC_API_KEY: synthAnth,
      OPENAI_API_KEY: "openai-placeholder",
      AWS_ACCESS_KEY_ID: "aws-id",
      AWS_SECRET_ACCESS_KEY: "aws-sec",
      AWS_SESSION_TOKEN: "aws-sess",
      AWS_BEARER_TOKEN_BEDROCK: "bedrock-tok",
      VERTEX_ACCESS_TOKEN: "vertex-tok",
      ECC_APP_PRIVATE_KEY: "pem-body",
      ECC_CUSTOM_TOKEN: "custom-tok",
      MY_API_KEY: "my-key",
      MY_SECRET: "my-sec",
      MY_PRIVATE_KEY: "my-pk",
      NODE_TEST_CONTEXT: "child-v8",
    });

    assert.equal(scrubbed.PATH, "/usr/bin");
    assert.equal(scrubbed.ECC_SAFE_FLAG, "ok");
    for (const k of [
      "LLM_GATEWAY_OIDC_TOKEN",
      "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
      "ACTIONS_ID_TOKEN_REQUEST_URL",
      "ECC_DEV_LOOPBACK_TOKEN",
      "GITHUB_TOKEN",
      "GH_TOKEN",
      "NPM_TOKEN",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_BEARER_TOKEN_BEDROCK",
      "VERTEX_ACCESS_TOKEN",
      "ECC_APP_PRIVATE_KEY",
      "ECC_CUSTOM_TOKEN",
      "MY_API_KEY",
      "MY_SECRET",
      "MY_PRIVATE_KEY",
      "NODE_TEST_CONTEXT",
    ]) {
      assert.equal(scrubbed[k], undefined, `Expected ${k} to be scrubbed`);
    }

    fs.writeFileSync(
      probeTest,
      [
        'import fs from "node:fs";',
        `fs.writeFileSync(${JSON.stringify(leakOut)}, JSON.stringify({`,
        "  oidc: process.env.LLM_GATEWAY_OIDC_TOKEN ?? null,",
        "  gh: process.env.GITHUB_TOKEN ?? null,",
        "  custom: process.env.ECC_CUSTOM_TOKEN ?? null,",
        "  benign: process.env.ECC_BENIGN_TEST_VAR ?? null,",
        "}));",
      ].join("\n"),
      "utf8",
    );

    const prevOidc = process.env.LLM_GATEWAY_OIDC_TOKEN;
    const prevGh = process.env.GITHUB_TOKEN;
    const prevCustom = process.env.ECC_CUSTOM_TOKEN;
    const prevBenign = process.env.ECC_BENIGN_TEST_VAR;
    process.env.LLM_GATEWAY_OIDC_TOKEN = "live-oidc-secret";
    process.env.GITHUB_TOKEN = synthGh;
    process.env.ECC_CUSTOM_TOKEN = "live-custom-secret";
    process.env.ECC_BENIGN_TEST_VAR = "visible";

    try {
      const code = runTestCommand(
        work,
        process.execPath,
        ["test/env.test.mjs"],
        "TEST_EXEC_ERR",
      );
      assert.equal(code, 0);
      const seen = JSON.parse(fs.readFileSync(leakOut, "utf8")) as Record<
        string,
        string | null
      >;
      assert.equal(seen.oidc, null);
      assert.equal(seen.gh, null);
      assert.equal(seen.custom, null);
      assert.equal(seen.benign, "visible");
    } finally {
      if (prevOidc === undefined) delete process.env.LLM_GATEWAY_OIDC_TOKEN;
      else process.env.LLM_GATEWAY_OIDC_TOKEN = prevOidc;
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevGh;
      if (prevCustom === undefined) delete process.env.ECC_CUSTOM_TOKEN;
      else process.env.ECC_CUSTOM_TOKEN = prevCustom;
      if (prevBenign === undefined) delete process.env.ECC_BENIGN_TEST_VAR;
      else process.env.ECC_BENIGN_TEST_VAR = prevBenign;
    }
  });

  it("rejects leading '-' CLI flag injection, blocks embedded diff --git anti-skip, and fails closed on signal termination", async () => {
    const work = createTempDir("ecc-g2-flags-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "test"), { recursive: true });

    assert.throws(
      () =>
        runTestCommand(
          repoDir,
          process.execPath,
          ["--eval=process.exit(1)//.test.mjs"],
          "RED_TEST_EXEC_ERROR",
        ),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_PATH",
    );
    assert.throws(
      () =>
        runTestCommand(
          repoDir,
          process.execPath,
          ["--import=data:text/javascript,evil.test.mjs"],
          "RED_TEST_EXEC_ERROR",
        ),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_PATH",
    );

    const sigTest = path.join(repoDir, "test", "sig.test.mjs");
    fs.writeFileSync(sigTest, 'process.kill(process.pid, "SIGTERM");\n', "utf8");
    assert.throws(
      () =>
        runTestCommand(
          repoDir,
          process.execPath,
          ["test/sig.test.mjs"],
          "RED_TEST_EXEC_ERROR",
        ),
      (err: unknown) =>
        err instanceof CliError &&
        err.code === "RED_TEST_EXEC_ERROR" &&
        err.message.includes("SIGTERM"),
    );

    const specPath = path.join(work, "spec.md");
    fs.writeFileSync(specPath, "# Spec\n", "utf8");
    let mode: "flag" | "diff-bypass" = "flag";
    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      const file =
        mode === "flag"
          ? { path: "--eval=pwn.test.mjs", content: "process.exit(1);\n" }
          : {
              path: "test/bypass.test.mjs",
              content:
                "/*\ndiff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n*/\nit.skip('hidden', () => {});\n",
            };
      return {
        status: 200,
        body: makeGatewayResponse(parsed, JSON.stringify({ files: [file] })),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-tok",
      };
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "m1.json"),
            outTelemetryPath: path.join(work, "t1.json"),
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "INVALID_PATH",
      );

      mode = "diff-bypass";
      await assert.rejects(
        () =>
          runTddRed({
            repoDir,
            specPath,
            outManifestPath: path.join(work, "m2.json"),
            outTelemetryPath: path.join(work, "t2.json"),
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "SKIPPED_TEST_FORBIDDEN",
      );
    } finally {
      await server.close();
    }
  });
});
