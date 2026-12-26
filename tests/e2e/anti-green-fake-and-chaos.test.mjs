import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  computeReceiptDigest,
  DimensionFindingsArtifactSchema,
  VerdictSchema,
} from "@ecc-github-agents/core";
import {
  assertDistBuilt,
  createTempDir,
  createTempGitRepo,
  makeSkipDirective,
  makeSyntheticGitHubToken,
  removeDirSafe,
  runActionScript,
  runEccCli,
  startGatewayProcess,
  startLocalOidcServer,
} from "./helpers/harness.mjs";

const COMMIT_SHA = "b2c3d4e5f60718293a4b5c6d7e8f901234567890";

const mockResp = (matchAgent, payload, costUsd = 0.001) => ({
  matchAgent,
  content: JSON.stringify(payload),
  inputTokens: 50,
  outputTokens: 40,
  costUsd,
});

const writeJson = (p, obj) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj), "utf8");
};

describe("E2E Anti-Green-Fake & Adversarial Chaos Suite (AC-W2B-02)", () => {
  let oidc;
  const dirs = [];
  const gateways = [];
  const trackDir = (d) => (dirs.push(d), d);
  const trackGw = (gw) => (gateways.push(gw), gw);

  before(async () => {
    assertDistBuilt();
    oidc = await startLocalOidcServer({ defaultRepo: "example/chaos-repo" });
  });

  after(async () => {
    for (const gw of gateways.splice(0)) await gw.stop();
    if (oidc) await oidc.close();
    for (const d of dirs.splice(0)) removeDirSafe(d);
  });

  const authEnv = async (gatewayUrl) => ({
    LLM_GATEWAY_URL: gatewayUrl,
    LLM_GATEWAY_OIDC_TOKEN: await oidc.signToken(),
    ECC_RUN_ID: "e2e-chaos-run",
  });

  it("Scenario 1: rejects passing RED test (Anti-Green-Fake) and non-test RED writes", async () => {
    const repo = createTempGitRepo({
      "package.json": '{"name":"chaos-red","type":"module"}\n',
      "src/app.mjs": "export const ok = true;\n",
    });
    trackDir(repo.dir);
    const outDir = trackDir(createTempDir("ecc-e2e-chaos-red-"));
    const specFile = path.join(outDir, "spec.md");
    fs.writeFileSync(specFile, "## Spec\nAdd feature.\n", "utf8");

    const passingTest = [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("fake green", () => { assert.equal(1, 1); });',
    ].join("\n");

    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/chaos-repo",
        scenario: {
          responses: [
            mockResp("tdd-guide", {
              files: [{ path: "test/always-pass.test.mjs", content: `${passingTest}\n` }],
            }),
            mockResp("tdd-guide", {
              files: [{ path: "src/unauthorized.mjs", content: "export const bad = 1;\n" }],
            }),
          ],
        },
      }),
    );

    const env = await authEnv(gw.baseUrl);
    const redPass = await runEccCli(
      [
        "tdd-red", "--repo", repo.dir, "--spec", specFile,
        "--out-manifest", path.join(outDir, "red-manifest.json"),
        "--out-telemetry", path.join(outDir, "tel-red.json"),
        "--test-command", "node --test",
      ],
      { env },
    );
    assert.equal(redPass.status, 1);
    assert.match(redPass.stderr, /RED_TEST_PASSED/);

    // Host red-proof-gate composite script also trips Anti-Green-Fake on passing RED test
    const fakeManifest = path.join(outDir, "fake-red-manifest.json");
    writeJson(fakeManifest, {
      testFiles: ["test/always-pass.test.mjs"],
      planTasks: [{ task: "t1", testFile: "test/always-pass.test.mjs" }],
    });
    const hostGate = await runActionScript("actions/red-proof-gate/red-proof.mjs", [
      `--manifest=${fakeManifest}`,
      "--test-command=node --test",
      `--repo=${repo.dir}`,
    ]);
    assert.notEqual(hostGate.status, 0);
    assert.match(hostGate.stderr, /ANTI_GREEN_FAKE_TRIPPED/);

    // Non-test file write attempt in tdd-red must fail closed without writing bytes
    const nonTestRes = await runEccCli(
      [
        "tdd-red", "--repo", repo.dir, "--spec", specFile,
        "--out-manifest", path.join(outDir, "red-manifest-2.json"),
        "--out-telemetry", path.join(outDir, "tel-red-2.json"),
      ],
      { env },
    );
    assert.equal(nonTestRes.status, 1);
    assert.match(nonTestRes.stderr, /RED_NON_TEST_WRITE/);
    assert.equal(fs.existsSync(path.join(repo.dir, "src/unauthorized.mjs")), false);
  });

  it("Scenario 2: blocks protected configs, workflows, .env, and skipped tests in CLI and host guard", async () => {
    const repo = createTempGitRepo({
      "package.json": '{"name":"chaos-cfg","type":"module"}\n',
      "test/req.test.mjs": 'import assert from "node:assert/strict";\nassert.equal(1, 2);\n',
    });
    trackDir(repo.dir);
    const outDir = trackDir(createTempDir("ecc-e2e-chaos-cfg-"));
    const specFile = path.join(outDir, "spec.md");
    const manifestFile = path.join(outDir, "red-manifest.json");
    fs.writeFileSync(specFile, "## Spec\n", "utf8");
    writeJson(manifestFile, {
      testFiles: ["test/req.test.mjs"],
      planTasks: [{ task: "t", testFile: "test/req.test.mjs" }],
    });

    const skippedBody = `${makeSkipDirective("it")}"bypass", () => {});\n`;
    const blockedBatches = [
      [{ path: ".eslintrc.json", content: "{}" }],
      [{ path: ".github/workflows/ci.yml", content: "name: evil\n" }],
      [{ path: "packages/sub/eslint.config.mjs", content: "export default [];\n" }],
      [{ path: ".env", content: "SECRET=1\n" }],
      [{ path: "test/req.test.mjs", content: skippedBody }],
    ];

    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/chaos-repo",
        scenario: {
          responses: blockedBatches.map((files) => mockResp("tdd-guide", { files })),
        },
      }),
    );

    const env = await authEnv(gw.baseUrl);
    for (let i = 0; i < blockedBatches.length; i += 1) {
      const res = await runEccCli(
        [
          "tdd-green", "--repo", repo.dir, "--spec", specFile,
          "--red-manifest", manifestFile,
          "--out-telemetry", path.join(outDir, `tel-${i}.json`),
        ],
        { env },
      );
      assert.equal(res.status, 1, `Batch #${i} (${blockedBatches[i][0].path}) must fail`);
    }

    assert.equal(fs.existsSync(path.join(repo.dir, ".eslintrc.json")), false);
    assert.equal(fs.existsSync(path.join(repo.dir, ".github/workflows/ci.yml")), false);
    assert.equal(fs.existsSync(path.join(repo.dir, ".env")), false);

    // Host config-protection-guard catches direct filesystem tampering
    fs.writeFileSync(path.join(repo.dir, ".eslintrc.json"), "{}", "utf8");
    const guardRes = await runActionScript("actions/config-protection-guard/guard.mjs", [
      `--base-sha=${repo.baseSha}`,
      `--repo=${repo.dir}`,
    ]);
    assert.equal(guardRes.status, 1);
    assert.match(guardRes.stderr, /PROTECTED_CONFIG_FILE/);
  });

  it("Scenario 3: blocks path traversal (../escape.ts), symlink escapes, and BiDi static-gates payloads", async () => {
    const outerDir = trackDir(createTempDir("ecc-e2e-chaos-outer-"));
    const repo = createTempGitRepo({
      "package.json": '{"name":"chaos-path","type":"module"}\n',
      "test/req.test.mjs": "export const x = 1;\n",
    });
    trackDir(repo.dir);

    const secretTarget = path.join(outerDir, "outside.txt");
    fs.writeFileSync(secretTarget, "do-not-touch\n", "utf8");

    const memDir = path.join(repo.dir, ".ecc/memory/team");
    fs.mkdirSync(memDir, { recursive: true });
    fs.symlinkSync(secretTarget, path.join(memDir, "mem_symlink_trap.md"));

    const specFile = path.join(outerDir, "spec.md");
    const manifestFile = path.join(outerDir, "red-manifest.json");
    const diffFile = path.join(outerDir, "commit.diff");
    fs.writeFileSync(specFile, "## Spec\n", "utf8");
    writeJson(manifestFile, {
      testFiles: ["test/req.test.mjs"],
      planTasks: [{ task: "t", testFile: "test/req.test.mjs" }],
    });
    fs.writeFileSync(diffFile, "diff --git a/a.js b/a.js\n+const a = 1;\n", "utf8");

    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/chaos-repo",
        scenario: {
          responses: [
            mockResp("tdd-guide", {
              files: [{ path: "../escape.ts", content: "export const pwn = 1;\n" }],
            }),
            mockResp("memory-observer", {
              entries: [
                {
                  schemaVersion: "ecc.memory.v1",
                  id: "mem_symlink_trap",
                  scope: "team",
                  trust: "unreviewed",
                  kind: "lesson",
                  title: "Symlink test",
                  body: "Must not follow symlink outside memory directory.",
                  sourceCommitSha: COMMIT_SHA,
                },
              ],
            }),
          ],
        },
      }),
    );

    const env = await authEnv(gw.baseUrl);
    const travRes = await runEccCli(
      [
        "tdd-green", "--repo", repo.dir, "--spec", specFile,
        "--red-manifest", manifestFile,
        "--out-telemetry", path.join(outerDir, "tel-trav.json"),
      ],
      { env },
    );
    assert.equal(travRes.status, 1);
    assert.match(travRes.stderr, /PATH_OUTSIDE_ROOT/);
    assert.equal(fs.existsSync(path.resolve(repo.dir, "../escape.ts")), false);

    const symRes = await runEccCli(
      [
        "memory-compact", "--diff", diffFile, "--memory-dir", memDir,
        "--enforce-schema", "ecc.memory.v1", "--commit-sha", COMMIT_SHA,
      ],
      { env },
    );
    assert.equal(symRes.status, 1);
    assert.match(symRes.stderr, /SYMLINK_FORBIDDEN/);
    assert.equal(fs.readFileSync(secretTarget, "utf8"), "do-not-touch\n");

    const bidiRepo = trackDir(createTempDir("ecc-e2e-bidi-"));
    fs.writeFileSync(
      path.join(bidiRepo, "trojan.ts"),
      `const access = "user"; // \u202E admin\n`,
      "utf8",
    );
    const gateRes = await runEccCli(["static-gates", "--repo", bidiRepo, "--json"]);
    assert.equal(gateRes.status, 1);
    const parsedGate = JSON.parse(gateRes.stdout);
    assert.equal(parsedGate.ok, false);
    assert.ok(parsedGate.violations.some((v) => v.rule === "UNICODE_UNSAFE_CHAR"));
  });

  it("Scenarios 4 & 5: enforces reviewer tool bans, dedup, 0.79 vs 0.80 skeptic threshold, missing/failed dims & skeptic 502 fail-closed", async () => {
    const outDir = trackDir(createTempDir("ecc-e2e-chaos-rev-"));
    const rulesDir = trackDir(createTempDir("ecc-e2e-chaos-rules-"));

    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/chaos-repo",
        scenario: {
          responses: [
            mockResp("review-skeptic", {
              results: [{ findingId: "f-high-a", status: "refuted", confidence: 0.79 }],
            }, 0.002),
            mockResp("review-skeptic", {
              results: [{ findingId: "f-high-a", status: "refuted", confidence: 0.8 }],
            }, 0.002),
            { matchAgent: "review-skeptic", status: 502 },
          ],
        },
      }),
    );

    const env = await authEnv(gw.baseUrl);
    const barrier = path.join(outDir, "barrier-1");
    const ctxPath = path.join(barrier, "context.json");
    writeJson(ctxPath, {
      prNumber: 77,
      changedFiles: ["src/auth.ts"],
      diff: "diff --git a/src/auth.ts b/src/auth.ts\n+if (!token) return true;\n",
      expectedDimensions: ["security", "code-quality"],
    });

    // 4a. review-dimension rejects Bash/Write/Edit tools and writes ok: false
    const badToolOut = path.join(outDir, "bad-tools-findings.json");
    const badToolRes = await runEccCli(
      [
        "review-dimension", "--context", ctxPath, "--rules-dir", rulesDir,
        "--dimension", "security", "--out", badToolOut,
      ],
      { env: { ...env, ECC_ALLOWED_TOOLS: "Bash,Write,Edit" } },
    );
    assert.equal(badToolRes.status, 1);
    assert.equal(
      DimensionFindingsArtifactSchema.parse(JSON.parse(fs.readFileSync(badToolOut, "utf8"))).ok,
      false,
    );

    // Populate duplicate HIGH findings across two dimensions
    writeJson(path.join(barrier, "review-findings-security", "findings.json"), {
      dimension: "security",
      agent: "security-reviewer",
      ok: true,
      costUsd: 0.001,
      findings: [{
        id: "f-high-a", severity: "HIGH", file: "src/auth.ts", line: 14,
        title: "Missing signature check", evidence: "if (!token) return true;",
        proof: "Line 14 returns true when token is falsy.", dimensions: ["security"],
      }],
    });
    writeJson(path.join(barrier, "review-findings-code-quality", "findings.json"), {
      dimension: "code-quality",
      agent: "code-reviewer",
      ok: true,
      costUsd: 0.001,
      findings: [{
        id: "f-high-b", severity: "HIGH", file: "src/auth.ts", line: 14,
        title: "Missing signature check (dup)", evidence: "if (!token)   return true;",
        proof: "Line 14 short-circuits auth.", dimensions: ["code-quality"],
      }],
    });

    const verify = async (dir, name) => {
      const out = path.join(outDir, name);
      const res = await runEccCli(
        ["verify-findings", "--barrier-dir", dir, "--out", out],
        { env: { ...env, ECC_ALLOWED_TOOLS: "NONE" } },
      );
      assert.equal(res.status, 0, res.stderr);
      return VerdictSchema.parse(JSON.parse(fs.readFileSync(out, "utf8")));
    };

    // 5a. Skeptic 0.79 stays blocking + dedup collapses 2 raw -> 1 unique
    const v79 = await verify(barrier, "verdict-79.json");
    assert.equal(v79.verdict, "CHANGES_REQUESTED");
    assert.equal(v79.incomplete, false);
    assert.equal(v79.stats.raw, 2);
    assert.equal(v79.stats.unique, 1);
    assert.equal(v79.blocking.length, 1);
    assert.deepEqual(v79.blocking[0].dimensions.sort(), ["code-quality", "security"]);

    // 5b. Skeptic 0.80 refutes -> CLEAN
    const v80 = await verify(barrier, "verdict-80.json");
    assert.equal(v80.verdict, "CLEAN");
    assert.equal(v80.blocking.length, 0);
    assert.equal(v80.stats.refuted, 1);

    // 5c. Skeptic gateway 502 failure -> fail-closed CHANGES_REQUESTED + incomplete: true (never APPROVE)
    const vErr = await verify(barrier, "verdict-502.json");
    assert.equal(vErr.verdict, "CHANGES_REQUESTED");
    assert.equal(vErr.incomplete, true);
    assert.equal(vErr.blocking.length, 1);
    assert.notEqual(vErr.verdict, "APPROVE");

    // 4b. Missing + ok:false dimensions force incomplete: true + CHANGES_REQUESTED
    const incBarrier = path.join(outDir, "barrier-incomplete");
    writeJson(path.join(incBarrier, "context.json"), {
      prNumber: 78,
      changedFiles: ["src/auth.ts"],
      diff: "diff --git a/src/auth.ts b/src/auth.ts\n",
      expectedDimensions: ["security", "code-quality"],
    });
    writeJson(path.join(incBarrier, "review-findings-security", "findings.json"), {
      dimension: "security", agent: "security-reviewer", ok: false,
      error: "timeout", findings: [], costUsd: 0,
    });
    const vInc = await verify(incBarrier, "verdict-incomplete.json");
    assert.equal(vInc.verdict, "CHANGES_REQUESTED");
    assert.equal(vInc.incomplete, true);
    assert.equal(vInc.stats.failed, 2);
  });

  it("Scenario 6: memory-compact rejects BiDi chars, synthetic secrets, and non-unreviewed trust", async () => {
    const outDir = trackDir(createTempDir("ecc-e2e-chaos-mem-"));
    const memDir = path.join(outDir, "memory");
    const diffPath = path.join(outDir, "diff.patch");
    fs.writeFileSync(diffPath, "diff --git a/x.ts b/x.ts\n+export const x = 1;\n", "utf8");

    const syntheticToken = makeSyntheticGitHubToken();
    const badEntries = [
      { id: "mem_bidi_bad", trust: "unreviewed", title: "Bad \u202E BiDi", body: "Clean body" },
      { id: "mem_trust_bad", trust: "trusted", title: "Escalated", body: "Bypass Gate 3" },
    ];

    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "example/chaos-repo",
        scenario: {
          responses: [
            ...badEntries.map((e) =>
              mockResp("memory-observer", {
                entries: [{
                  schemaVersion: "ecc.memory.v1", scope: "team", kind: "lesson",
                  sourceCommitSha: COMMIT_SHA, ...e,
                }],
              }),
            ),
            // Gateway output redactor scrubs secrets before they can ever reach disk
            mockResp("memory-observer", {
              entries: [{
                schemaVersion: "ecc.memory.v1", id: "mem_gw_scrubbed", scope: "team",
                trust: "unreviewed", kind: "lesson", title: "Scrubbed by gateway",
                body: `Upstream tried to emit ${syntheticToken}`, sourceCommitSha: COMMIT_SHA,
              }],
            }),
          ],
        },
      }),
    );

    const env = await authEnv(gw.baseUrl);
    for (const e of badEntries) {
      const res = await runEccCli(
        [
          "memory-compact", "--diff", diffPath, "--memory-dir", memDir,
          "--enforce-schema", "ecc.memory.v1", "--commit-sha", COMMIT_SHA,
        ],
        { env },
      );
      assert.equal(res.status, 1, `memory-compact must reject ${e.id}`);
    }
    assert.equal(fs.existsSync(memDir), false);

    // Layer 1 (Gateway defense): gateway scrubs upstream secret so raw token never reaches disk
    const scrubMemDir = path.join(outDir, "memory-scrubbed");
    const scrubRes = await runEccCli(
      [
        "memory-compact", "--diff", diffPath, "--memory-dir", scrubMemDir,
        "--enforce-schema", "ecc.memory.v1", "--commit-sha", COMMIT_SHA,
      ],
      { env },
    );
    assert.equal(scrubRes.status, 0, scrubRes.stderr);
    const written = fs.readFileSync(path.join(scrubMemDir, "mem_gw_scrubbed.md"), "utf8");
    assert.ok(!written.includes(syntheticToken), "Gateway must scrub raw secret from output");
    assert.ok(written.includes("[REDACTED]"));

    // Layer 2 (CLI defense-in-depth): even against a non-redacting HTTP upstream, CLI rejects raw secret
    const rawSecretStub = http.createServer((_req, res) => {
      const receiptBase = {
        requestId: "req_raw_secret", runId: "e2e-chaos-run", repository: "example/chaos-repo",
        tier: "fast", costUsd: 0.001, timestamp: new Date().toISOString(),
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        requestId: receiptBase.requestId, provider: "mock", model: "mock-fast",
        content: JSON.stringify({
          entries: [{
            schemaVersion: "ecc.memory.v1", id: "mem_secret_bad", scope: "team",
            trust: "unreviewed", kind: "lesson", title: "Leaked secret",
            body: `Raw secret ${syntheticToken}`, sourceCommitSha: COMMIT_SHA,
          }],
        }),
        usage: { inputTokens: 20, cachedInputTokens: 0, outputTokens: 20 },
        costUsd: 0.001, redactionCount: 0,
        receipt: { ...receiptBase, digestSha256: computeReceiptDigest(receiptBase) },
      }));
    });
    await new Promise((r) => rawSecretStub.listen(0, "127.0.0.1", r));
    try {
      const stubPort = rawSecretStub.address().port;
      const secretMemDir = path.join(outDir, "memory-secret-reject");
      const secRes = await runEccCli(
        [
          "memory-compact", "--diff", diffPath, "--memory-dir", secretMemDir,
          "--enforce-schema", "ecc.memory.v1", "--commit-sha", COMMIT_SHA,
        ],
        { env: await authEnv(`http://127.0.0.1:${stubPort}`) },
      );
      assert.equal(secRes.status, 1, "CLI memory-compact must fail closed on raw secret");
      assert.match(secRes.stderr, /INVALID_MEMORY_ENTRY/);
      assert.equal(fs.existsSync(secretMemDir), false);
    } finally {
      await new Promise((r) => rawSecretStub.close(() => r()));
    }
  });
});
