import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  assertNoSymlinkInPath,
  assertReadOnlyToolsOnly,
  BudgetExceededError,
  CliError,
  CliUsageError,
  EccAssetLoader,
  GatewayClient,
  GatewayHttpError,
  MAX_TOTAL_RULES_BYTES,
  runInit,
  runMemoryCompact,
  runPlan,
  runReviewDimension,
  runTddGreen,
  writeFileAtomic,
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

describe("Gate 2 P1/P2 regressions — nested gateway errors, rules bounds, ancestor symlinks, manifest & allowlist", () => {
  it("parses nested gateway 402 budget & 4xx error codes accurately and flushes non-zero spentUsd", async () => {
    const work = createTempDir("ecc-g2-gw-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const issuePath = path.join(work, "issue.json");
    fs.writeFileSync(
      issuePath,
      JSON.stringify({ number: 9, title: "Nested err", body: "body" }),
      "utf8",
    );

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { agent: string };
      if (parsed.agent === "nested-402" || parsed.agent === "planner") {
        return {
          status: 402,
          body: {
            error: { code: "BUDGET_EXCEEDED", message: "Budget exceeded (run cap)" },
            budget: { scope: "run", spentUsd: 1.75, limitUsd: 2.0 },
          },
        };
      }
      if (parsed.agent === "nested-401") {
        return {
          status: 401,
          body: { error: { code: "INVALID_TOKEN", message: "JWT expired" } },
        };
      }
      if (parsed.agent === "nested-403") {
        return {
          status: 403,
          body: { error: { code: "FORBIDDEN_CALLER", message: "Repo denied" } },
        };
      }
      return {
        status: 413,
        body: { error: { code: "PAYLOAD_TOO_LARGE", message: "Body > 512KB" } },
      };
    });

    try {
      const client = new GatewayClient({ baseUrl: server.url, token: "tok" });

      await assert.rejects(
        () =>
          client.complete({
            runId: "r1",
            agent: "nested-402",
            tier: "standard",
            maxBudgetUsd: 2.0,
            messages: [{ role: "user", content: "hi" }],
          }),
        (err: unknown) =>
          err instanceof BudgetExceededError &&
          err.partialCostUsd === 1.75 &&
          err.budgetScope === "run" &&
          err.limitUsd === 2.0,
      );

      for (const [agent, status, code] of [
        ["nested-401", 401, "INVALID_TOKEN"],
        ["nested-403", 403, "FORBIDDEN_CALLER"],
        ["nested-413", 413, "PAYLOAD_TOO_LARGE"],
      ] as const) {
        await assert.rejects(
          () =>
            client.complete({
              runId: "r2",
              agent,
              tier: "standard",
              maxBudgetUsd: 2.0,
              messages: [{ role: "user", content: "hi" }],
            }),
          (err: unknown) =>
            err instanceof GatewayHttpError &&
            err.status === status &&
            err.code === code,
        );
      }

      const telPath = path.join(work, "plan-tel-402.json");
      await assert.rejects(
        () =>
          runPlan({
            repoDir,
            issueJsonPath: issuePath,
            outPlanPath: path.join(work, "plan.json"),
            outTelemetryPath: telPath,
            env: {
              LLM_GATEWAY_URL: server.url,
              LLM_GATEWAY_OIDC_TOKEN: "tok",
            },
          }),
        (err: unknown) => err instanceof BudgetExceededError,
      );
      const tel = JSON.parse(fs.readFileSync(telPath, "utf8")) as {
        budgetExceeded: boolean;
        totalCostUsd: number;
      };
      assert.equal(tel.budgetExceeded, true);
      assert.equal(tel.totalCostUsd, 1.75);
    } finally {
      await server.close();
    }
  });

  it("bounds --rules-dir to <= 64 KiB, skips repo root README/docs/fixtures, and applies detected stack overlays in review-dimension", async () => {
    const work = createTempDir("ecc-g2-rules-");
    tempDirs.push(work);
    const repoRoot = path.join(work, "repo");
    fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, "docs", "spec"), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, "fixtures"), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, ".ecc", "rules", "typescript"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(repoRoot, "README.md"), "REPO_README_DO_NOT_SLURP", "utf8");
    fs.writeFileSync(path.join(repoRoot, "CHANGELOG.md"), "REPO_CHANGELOG_DO_NOT_SLURP", "utf8");
    fs.writeFileSync(path.join(repoRoot, "docs", "spec", "s.md"), "DOCS_SPEC_DO_NOT_SLURP", "utf8");
    fs.writeFileSync(path.join(repoRoot, "fixtures", "f.md"), "FIXTURE_DO_NOT_SLURP", "utf8");
    fs.writeFileSync(
      path.join(repoRoot, ".ecc", "rules", "typescript", "strict.md"),
      "TS_OVERLAY_RULE_INCLUDED",
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoRoot, ".ecc", "rules", "big1.md"),
      "A".repeat(40 * 1024),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoRoot, ".ecc", "rules", "big2.md"),
      "B".repeat(40 * 1024),
      "utf8",
    );

    const loader = new EccAssetLoader();
    const rules = loader.loadRulesForStacks(["typescript"], repoRoot);
    const totalBytes = rules.reduce(
      (sum, r) => sum + Buffer.byteLength(r.content, "utf8"),
      0,
    );
    assert.ok(totalBytes <= MAX_TOTAL_RULES_BYTES, `Exceeded 64 KiB cap: ${totalBytes}`);
    const joined = rules.map((r) => r.content).join("\n");
    assert.ok(joined.includes("TS_OVERLAY_RULE_INCLUDED"));
    assert.equal(joined.includes("REPO_README_DO_NOT_SLURP"), false);
    assert.equal(joined.includes("DOCS_SPEC_DO_NOT_SLURP"), false);
    assert.equal(joined.includes("FIXTURE_DO_NOT_SLURP"), false);

    const bareRepo = path.join(work, "bare-repo");
    fs.mkdirSync(path.join(bareRepo, ".git"), { recursive: true });
    fs.writeFileSync(path.join(bareRepo, "README.md"), "BARE_README_IGNORE", "utf8");
    const bareRules = loader.loadRulesForStacks(["typescript"], bareRepo);
    assert.equal(
      bareRules.some((r) => r.content.includes("BARE_README_IGNORE")),
      false,
    );

    let capturedSystemPrefix = "";
    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as {
        runId: string;
        tier: "standard";
        systemPrefix?: string;
      };
      capturedSystemPrefix = parsed.systemPrefix ?? "";
      return {
        status: 200,
        body: makeGatewayResponse(parsed, JSON.stringify({ findings: [] })),
      };
    });

    try {
      const ctxPath = path.join(work, "ctx.json");
      fs.writeFileSync(
        ctxPath,
        JSON.stringify({
          changedFiles: ["src/auth.ts"],
          diff: "+export const ok = true;\n",
          expectedDimensions: ["code-quality"],
        }),
        "utf8",
      );
      await runReviewDimension({
        contextPath: ctxPath,
        rulesDir: repoRoot,
        outPath: path.join(work, "rev.json"),
        dimension: "code-quality",
        env: { LLM_GATEWAY_URL: server.url, LLM_GATEWAY_OIDC_TOKEN: "tok" },
      });
      assert.ok(capturedSystemPrefix.includes("TS_OVERLAY_RULE_INCLUDED"));
      assert.equal(capturedSystemPrefix.includes("REPO_README_DO_NOT_SLURP"), false);
    } finally {
      await server.close();
    }
  });

  it("blocks <symlink>/nested parent-segment traversals in writeFileAtomic, init, and memory-compact, plus secret titles", async () => {
    const work = createTempDir("ecc-g2-sym-");
    tempDirs.push(work);
    const outside = createTempDir("ecc-g2-outside-");
    tempDirs.push(outside);
    const symLink = path.join(work, "escape-link");
    fs.symlinkSync(outside, symLink);

    assert.throws(
      () => assertNoSymlinkInPath(path.join(symLink, "nested", "a.txt")),
      (err: unknown) => err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
    );
    assert.throws(
      () => writeFileAtomic(path.join(symLink, "nested", "out.txt"), "data"),
      (err: unknown) => err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
    );
    assert.throws(
      () =>
        runInit({
          targetDir: path.join(symLink, "nested-repo"),
          preset: "minimal",
        }),
      (err: unknown) => err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
    );

    const diffPath = path.join(work, "c.diff");
    fs.writeFileSync(diffPath, "+change\n", "utf8");
    const sha = "a".repeat(40);
    await assert.rejects(
      () =>
        runMemoryCompact({
          diffPath,
          memoryDir: path.join(symLink, "nested-mem", "team"),
          enforceSchema: "ecc.memory.v1",
          commitSha: sha,
          env: {
            LLM_GATEWAY_URL: "http://127.0.0.1:1",
            LLM_GATEWAY_OIDC_TOKEN: "tok",
          },
        }),
      (err: unknown) => err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
    );

    const synthToken = makeSyntheticGitHubToken();
    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "fast" };
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({
            entries: [
              {
                id: "mem_secret_title",
                trust: "unreviewed",
                kind: "lesson",
                title: `Token ${synthToken} leaked`,
                body: "Clean body text",
              },
            ],
          }),
        ),
      };
    });
    try {
      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: path.join(work, "clean-mem"),
            enforceSchema: "ecc.memory.v1",
            commitSha: sha,
            env: { LLM_GATEWAY_URL: server.url, LLM_GATEWAY_OIDC_TOKEN: "tok" },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_MEMORY_ENTRY",
      );
    } finally {
      await server.close();
    }
  });

  it("rejects forged RedManifest non-test files in tdd-green, enforces strict read-only tool allowlist, and rejects IPv6 bracket host in init", async () => {
    const work = createTempDir("ecc-g2-p2-");
    tempDirs.push(work);
    const repoDir = path.join(work, "repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "app.js"), "export const x = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "package.json"), "{}", "utf8");
    const specPath = path.join(work, "spec.md");
    fs.writeFileSync(specPath, "# Spec\n", "utf8");

    for (const forgedPath of ["src/app.js", "package.json", "--eval=x.test.mjs"]) {
      const mPath = path.join(work, `forged-${Buffer.from(forgedPath).toString("hex")}.json`);
      fs.writeFileSync(
        mPath,
        JSON.stringify({
          testFiles: [forgedPath],
          planTasks: [{ task: "t", testFile: forgedPath }],
        }),
        "utf8",
      );
      await assert.rejects(
        () =>
          runTddGreen({
            repoDir,
            specPath,
            redManifestPath: mPath,
            outTelemetryPath: path.join(work, "tel.json"),
            env: {
              LLM_GATEWAY_URL: "http://127.0.0.1:1",
              LLM_GATEWAY_OIDC_TOKEN: "tok",
            },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_RED_MANIFEST",
      );
    }

    assertReadOnlyToolsOnly("NONE", "plan");
    assertReadOnlyToolsOnly("Read,Grep,Glob", "plan");
    for (const badTools of ["BashTool", "WriteFile", "bash_exec", "Read,WriteFile"]) {
      assert.throws(
        () => assertReadOnlyToolsOnly(badTools, "plan"),
        (err: unknown) => err instanceof CliError && err.code === "FORBIDDEN_TOOLS",
      );
    }

    assert.throws(
      () =>
        runInit({
          targetDir: path.join(work, "ipv6-init"),
          preset: "review-only",
          gatewayUrl: "http://[::1]:8787",
        }),
      (err: unknown) =>
        err instanceof CliUsageError &&
        err.code === "INVALID_GATEWAY_HOST" &&
        err.exitCode === 2,
    );
  });
});
