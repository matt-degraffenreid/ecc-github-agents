import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  DimensionFindingsArtifactSchema,
  VerdictSchema,
} from "@ecc-github-agents/core";
import {
  CliError,
  runReviewDimension,
  runVerifyFindings,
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

describe("review-dimension — zero tools, FINDINGS_SCHEMA proof & fail-closed artifacts", () => {
  it("produces validated findings artifact and rejects Bash/Write/Edit or missing proof on HIGH/CRITICAL", async () => {
    const work = createTempDir("ecc-review-");
    tempDirs.push(work);
    const rulesDir = path.join(work, "rules");
    fs.mkdirSync(rulesDir, { recursive: true });
    fs.writeFileSync(path.join(rulesDir, "sec.md"), "Require proof.\n", "utf8");

    const ctxPath = path.join(work, "context.json");
    fs.writeFileSync(
      ctxPath,
      JSON.stringify({
        prNumber: 15,
        changedFiles: ["src/auth.ts"],
        diff: "diff --git a/src/auth.ts b/src/auth.ts\n+++ b/src/auth.ts\n@@ -1 +1 @@\n+const ok = true;\n",
        expectedDimensions: ["security"],
      }),
      "utf8",
    );

    let mode: "valid" | "missing-proof" | "http-500" = "valid";
    const server = await startStubHttpServer((_req, bodyText) => {
      if (mode === "http-500") {
        return { status: 500, body: { error: "UPSTREAM_FAIL" } };
      }
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "standard" };
      if (mode === "missing-proof") {
        return {
          status: 200,
          body: makeGatewayResponse(
            parsed,
            JSON.stringify({
              findings: [
                {
                  id: "F-BAD",
                  severity: "HIGH",
                  file: "src/auth.ts",
                  title: "Missing proof",
                  evidence: "line 1",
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
            findings: [
              {
                id: "F-1",
                severity: "HIGH",
                file: "src/auth.ts",
                line: 1,
                title: "Auth bypass",
                evidence: "const ok = true;",
                proof: "Bypasses verification unconditionally on line 1",
                dimensions: ["security"],
              },
            ],
          }),
        ),
      };
    });

    try {
      const outOk = path.join(work, "ok-findings.json");
      const artifact = await runReviewDimension({
        contextPath: ctxPath,
        rulesDir,
        outPath: outOk,
        dimension: "security",
        agent: "security-reviewer",
        env: {
          LLM_GATEWAY_URL: server.url,
          LLM_GATEWAY_OIDC_TOKEN: "oidc-review-token",
          ECC_ALLOWED_TOOLS: "NONE",
        },
      });
      assert.equal(artifact.ok, true);
      assert.equal(artifact.findings.length, 1);

      const outTools = path.join(work, "tools-fail.json");
      await assert.rejects(
        () =>
          runReviewDimension({
            contextPath: ctxPath,
            rulesDir,
            outPath: outTools,
            dimension: "security",
            env: {
              LLM_GATEWAY_URL: server.url,
              LLM_GATEWAY_OIDC_TOKEN: "oidc-review-token",
              ECC_ALLOWED_TOOLS: "Bash,Write,Edit",
            },
          }),
        (err: unknown) => err instanceof CliError && err.code === "FORBIDDEN_TOOLS",
      );
      const toolsArtifact = DimensionFindingsArtifactSchema.parse(
        JSON.parse(fs.readFileSync(outTools, "utf8")),
      );
      assert.equal(toolsArtifact.ok, false);

      mode = "missing-proof";
      const outProof = path.join(work, "proof-fail.json");
      await assert.rejects(
        () =>
          runReviewDimension({
            contextPath: ctxPath,
            rulesDir,
            outPath: outProof,
            dimension: "security",
            env: {
              LLM_GATEWAY_URL: server.url,
              LLM_GATEWAY_OIDC_TOKEN: "oidc-review-token",
            },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_FINDINGS_SCHEMA",
      );
      const proofArtifact = DimensionFindingsArtifactSchema.parse(
        JSON.parse(fs.readFileSync(outProof, "utf8")),
      );
      assert.equal(proofArtifact.ok, false);

      mode = "http-500";
      const outErr = path.join(work, "http-fail.json");
      await assert.rejects(() =>
        runReviewDimension({
          contextPath: ctxPath,
          rulesDir,
          outPath: outErr,
          dimension: "security",
          env: {
            LLM_GATEWAY_URL: server.url,
            LLM_GATEWAY_OIDC_TOKEN: "oidc-review-token",
          },
        }),
      );
      const errArtifact = DimensionFindingsArtifactSchema.parse(
        JSON.parse(fs.readFileSync(outErr, "utf8")),
      );
      assert.equal(errArtifact.ok, false);
      assert.deepEqual(errArtifact.findings, []);

      const badRevOut = path.join(work, "missing-dim.json");
      await assert.rejects(
        () =>
          runReviewDimension({
            contextPath: path.join(work, "none.json"),
            rulesDir: work,
            outPath: badRevOut,
            env: {
              LLM_GATEWAY_URL: server.url,
              LLM_GATEWAY_OIDC_TOKEN: "oidc-review-token",
            },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "MISSING_DIMENSION",
      );
      assert.equal(JSON.parse(fs.readFileSync(badRevOut, "utf8")).ok, false);
    } finally {
      await server.close();
    }
  });
});

describe("verify-findings — 4 barrier layouts, dedup, 0.79/0.80 skeptic & fail-closed rules", () => {
  it("discovers all 4 barrier layouts, deduplicates file::evidence, and enforces 0.79 vs 0.80 refute confidence", async () => {
    const barrier = createTempDir("ecc-barrier-4layouts-");
    tempDirs.push(barrier);
    const outPath = path.join(barrier, "verdict.json");

    fs.writeFileSync(
      path.join(barrier, "context.json"),
      JSON.stringify({
        prNumber: 99,
        changedFiles: ["src/a.ts"],
        diff: "+const a = 1;\n",
        expectedDimensions: ["dim1", { key: "dim2" }, "dim3", "dim4"],
      }),
      "utf8",
    );

    const sharedFinding = {
      id: "F-SHARED",
      severity: "HIGH",
      file: "src/a.ts",
      line: 1,
      title: "Shared finding",
      evidence: "const a = 1;",
      proof: "Concrete proof",
      dimensions: ["dim1"],
    };

    const refutableFinding = {
      id: "F-REFUTE",
      severity: "HIGH",
      file: "src/b.ts",
      line: 2,
      title: "False positive",
      evidence: "const b = 2;",
      proof: "Claimed issue",
      dimensions: ["dim3"],
    };

    fs.mkdirSync(path.join(barrier, "dim1"), { recursive: true });
    fs.writeFileSync(
      path.join(barrier, "dim1", "findings.json"),
      JSON.stringify({
        dimension: "dim1",
        agent: "code-reviewer",
        ok: true,
        findings: [sharedFinding],
        costUsd: 0.01,
      }),
      "utf8",
    );

    fs.mkdirSync(path.join(barrier, "review-findings-dim2"), { recursive: true });
    fs.writeFileSync(
      path.join(barrier, "review-findings-dim2", "findings.json"),
      JSON.stringify({
        dimension: "dim2",
        agent: "security-reviewer",
        ok: true,
        findings: [
          { ...sharedFinding, id: "F-DUP", severity: "CRITICAL", dimensions: ["dim2"] },
        ],
        costUsd: 0.02,
      }),
      "utf8",
    );

    fs.writeFileSync(
      path.join(barrier, "findings-dim3.json"),
      JSON.stringify({
        dimension: "dim3",
        agent: "code-reviewer",
        ok: true,
        findings: [refutableFinding],
        costUsd: 0.01,
      }),
      "utf8",
    );

    fs.writeFileSync(
      path.join(barrier, "dim4.json"),
      JSON.stringify({
        dimension: "dim4",
        agent: "code-reviewer",
        ok: true,
        findings: [
          {
            id: "F-LOW",
            severity: "LOW",
            file: "src/c.ts",
            title: "Nit",
            evidence: "spacing",
            dimensions: ["dim4"],
          },
        ],
        costUsd: 0.01,
      }),
      "utf8",
    );

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "reasoning" };
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({
            results: [
              {
                findingId: "F-DUP",
                status: "refuted",
                confidence: 0.79,
                reason: "Not confident enough",
              },
              {
                findingId: "F-REFUTE",
                status: "refuted",
                confidence: 0.8,
                reason: "Verified safe",
              },
            ],
          }),
          { costUsd: 0.05 },
        ),
      };
    });

    try {
      const verdict = await runVerifyFindings({
        barrierDir: barrier,
        outPath,
        env: {
          LLM_GATEWAY_URL: server.url,
          LLM_GATEWAY_OIDC_TOKEN: "oidc-verify-token",
          ECC_REFUTE_MIN_CONFIDENCE: "0.8",
        },
      });

      assert.equal(verdict.verdict, "CHANGES_REQUESTED");
      assert.equal(verdict.incomplete, false);
      assert.equal(verdict.stats.dimensions, 4);
      assert.equal(verdict.stats.raw, 4);
      assert.equal(verdict.stats.unique, 3);
      assert.equal(verdict.stats.refuted, 1);
      assert.equal(verdict.blocking.length, 1);
      assert.equal(verdict.blocking[0]?.severity, "CRITICAL");
      assert.deepEqual(verdict.blocking[0]?.dimensions, ["dim1", "dim2"]);
      assert.equal(verdict.advisory.length, 1);
      assert.ok(VerdictSchema.safeParse(JSON.parse(fs.readFileSync(outPath, "utf8"))).success);
    } finally {
      await server.close();
    }
  });

  it("fails closed on missing/malformed dimensions, ok:false artifacts, and skeptic failures (NEVER emits APPROVE)", async () => {
    const barrier = createTempDir("ecc-barrier-fail-");
    tempDirs.push(barrier);

    fs.writeFileSync(
      path.join(barrier, "context.json"),
      JSON.stringify({
        changedFiles: ["src/a.ts"],
        diff: "+x\n",
        expectedDimensions: ["sec", "missing-dim", "broken-json", "failed-dim"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(barrier, "sec.json"),
      JSON.stringify({
        dimension: "sec",
        agent: "security-reviewer",
        ok: true,
        findings: [
          {
            id: "F-CRIT",
            severity: "CRITICAL",
            file: "src/a.ts",
            title: "RCE",
            evidence: "exec(user)",
            proof: "Direct user input to exec",
            dimensions: ["sec"],
          },
        ],
        costUsd: 0.01,
      }),
      "utf8",
    );
    fs.writeFileSync(path.join(barrier, "broken-json.json"), "{bad json", "utf8");
    fs.writeFileSync(
      path.join(barrier, "failed-dim.json"),
      JSON.stringify({
        dimension: "failed-dim",
        agent: "code-reviewer",
        ok: false,
        error: "timeout",
        findings: [],
        costUsd: 0,
      }),
      "utf8",
    );

    let mode: "502" | "bad-schema" = "502";
    const server = await startStubHttpServer((_req, bodyText) => {
      if (mode === "502") {
        return { status: 502, body: { error: "SKEPTIC_DOWN" } };
      }
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "reasoning" };
      return {
        status: 200,
        body: makeGatewayResponse(parsed, JSON.stringify({ unexpected: true })),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-verify-token",
      };
      const outPath = path.join(barrier, "verdict-fail.json");
      const verdict = await runVerifyFindings({
        barrierDir: barrier,
        outPath,
        env,
      });

      assert.equal(verdict.verdict, "CHANGES_REQUESTED");
      assert.notEqual(verdict.verdict as string, "APPROVE");
      assert.equal(verdict.incomplete, true);
      assert.equal(verdict.blocking.length, 1);
      assert.equal(verdict.stats.failed, 3);
      assert.ok(typeof verdict.error === "string" && verdict.error.length > 0);

      mode = "bad-schema";
      const verdict2 = await runVerifyFindings({
        barrierDir: barrier,
        outPath: path.join(barrier, "verdict-bad-skep.json"),
        env,
      });
      assert.equal(verdict2.verdict, "CHANGES_REQUESTED");
      assert.equal(verdict2.incomplete, true);
      assert.ok(verdict2.error?.includes("Skeptic"));

      await assert.rejects(
        () =>
          runVerifyFindings({
            barrierDir: barrier,
            outPath,
            env: { ...env, ECC_ALLOWED_TOOLS: "Bash" },
          }),
        (err: unknown) => err instanceof CliError && err.code === "FORBIDDEN_TOOLS",
      );

      const badBarrier = createTempDir("ecc-bad-barrier-");
      tempDirs.push(badBarrier);
      fs.writeFileSync(
        path.join(badBarrier, "context.json"),
        JSON.stringify({ invalid: true }),
        "utf8",
      );
      await assert.rejects(
        () => runVerifyFindings({ barrierDir: badBarrier, outPath, env }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_REVIEW_CONTEXT",
      );
    } finally {
      await server.close();
    }
  });

  it("returns CLEAN without calling skeptic when all dimensions succeed with zero HIGH/CRITICAL findings", async () => {
    const barrier = createTempDir("ecc-barrier-clean-");
    tempDirs.push(barrier);
    fs.writeFileSync(
      path.join(barrier, "context.json"),
      JSON.stringify({
        changedFiles: ["src/a.ts"],
        diff: "+x\n",
        expectedDimensions: ["code-quality"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(barrier, "code-quality.json"),
      JSON.stringify({
        dimension: "code-quality",
        agent: "code-reviewer",
        ok: true,
        findings: [],
        costUsd: 0.01,
      }),
      "utf8",
    );

    const outPath = path.join(barrier, "verdict-clean.json");
    const verdict = await runVerifyFindings({
      barrierDir: barrier,
      outPath,
      env: {},
    });
    assert.equal(verdict.verdict, "CLEAN");
    assert.equal(verdict.incomplete, false);
  });
});
