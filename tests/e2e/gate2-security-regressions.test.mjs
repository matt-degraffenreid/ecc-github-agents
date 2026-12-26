import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  assertDistBuilt,
  createTempDir,
  createTempGitRepo,
  removeDirSafe,
  runEccCli,
  startGatewayProcess,
  startLocalOidcServer,
} from "./helpers/harness.mjs";

const VALID_REF = "1111111111111111111111111111111111111111";
const VALID_IMAGE = `ghcr.io/example-org/ecc-ci-runner@sha256:${"a".repeat(64)}`;

describe("E2E Gate 2 Security Regressions (OIDC workflow ref boundaries, init parent-symlink, child env scrubbing)", () => {
  let oidc;
  const dirs = [];
  const gateways = [];
  const trackDir = (d) => (dirs.push(d), d);
  const trackGw = (gw) => (gateways.push(gw), gw);

  before(async () => {
    assertDistBuilt();
    oidc = await startLocalOidcServer({
      defaultRepo: "org/repo",
      defaultWorkflowRef: "org/repo/.github/workflows/x.yml@refs/heads/main",
    });
  });

  after(async () => {
    for (const gw of gateways.splice(0)) await gw.stop();
    if (oidc) await oidc.close();
    for (const d of dirs.splice(0)) removeDirSafe(d);
  });

  it("rejects job_workflow_ref branch-suffix bypass (@refs/heads/main-evil) and '..' traversal with 403 FORBIDDEN_CALLER", async () => {
    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "org/repo",
        allowedWorkflows: "org/repo/.github/workflows/x.yml@refs/heads/main",
        scenario: {
          responses: [
            {
              matchAgent: "planner",
              content: "ok",
              inputTokens: 40,
              outputTokens: 20,
              costUsd: 0.001,
            },
          ],
        },
      }),
    );

    const postComplete = (token) =>
      fetch(`${gw.baseUrl}/v1/complete`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          runId: "gate2-oidc-ref-check",
          agent: "planner",
          tier: "fast",
          maxBudgetUsd: 1.0,
          messages: [{ role: "user", content: "verify ref boundary" }],
        }),
      });

    // Exact allowlisted workflow ref succeeds (200)
    const exactTok = await oidc.signToken({
      repository: "org/repo",
      job_workflow_ref: "org/repo/.github/workflows/x.yml@refs/heads/main",
    });
    assert.equal((await postComplete(exactTok)).status, 200);

    // Branch-suffix prefix bypass must be rejected with 403 FORBIDDEN_CALLER
    const suffixTok = await oidc.signToken({
      repository: "org/repo",
      job_workflow_ref: "org/repo/.github/workflows/x.yml@refs/heads/main-evil",
    });
    const suffixRes = await postComplete(suffixTok);
    assert.equal(suffixRes.status, 403);
    assert.equal((await suffixRes.json()).error.code, "FORBIDDEN_CALLER");

    // Path traversal segment ("..") inside job_workflow_ref must be rejected with 403 FORBIDDEN_CALLER
    const travTok = await oidc.signToken({
      repository: "org/repo",
      job_workflow_ref:
        "org/repo/.github/workflows/sub/../x.yml@refs/heads/main",
    });
    const travRes = await postComplete(travTok);
    assert.equal(travRes.status, 403);
    assert.equal((await travRes.json()).error.code, "FORBIDDEN_CALLER");
  });

  it("blocks parent-segment symlink (<symlink>/nested) passed to ecc-ci init --out-dir without writing through symlink", async () => {
    const workDir = trackDir(createTempDir("ecc-e2e-init-sym-"));
    const outsideDir = path.join(workDir, "outside-target");
    fs.mkdirSync(outsideDir, { recursive: true });
    const symlinkParent = path.join(workDir, "link-parent");
    fs.symlinkSync(outsideDir, symlinkParent);

    const nestedOutDir = path.join(symlinkParent, "nested");
    const res = await runEccCli([
      "init",
      "--out-dir",
      nestedOutDir,
      "--preset",
      "minimal",
      "--owner",
      "example-org",
      "--ref",
      VALID_REF,
      "--image",
      VALID_IMAGE,
    ]);

    assert.equal(res.status, 1);
    assert.match(res.stderr, /SYMLINK_FORBIDDEN/);
    assert.equal(
      fs.existsSync(path.join(outsideDir, "nested")),
      false,
      "init must not create directories or files through a parent symlink",
    );
  });

  it("scrubs LLM_GATEWAY_OIDC_TOKEN and ACTIONS_ID_TOKEN_REQUEST_TOKEN from ecc-ci tdd-red child test process env", async () => {
    const repo = createTempGitRepo({
      "package.json": '{"name":"scrub-e2e","type":"module"}\n',
      "src/app.mjs": "export const ok = true;\n",
    });
    trackDir(repo.dir);
    const outDir = trackDir(createTempDir("ecc-e2e-scrub-out-"));
    const witnessPath = path.join(outDir, "child-env-witness.json");
    const specFile = path.join(outDir, "spec.md");
    fs.writeFileSync(specFile, "## Spec\nVerify scrubbed test env.\n", "utf8");

    const testSource = [
      'import assert from "node:assert/strict";',
      'import fs from "node:fs";',
      'import { test } from "node:test";',
      "",
      'test("child test env must not receive gateway or OIDC tokens", () => {',
      "  const witness = {",
      "    hasGatewayOidcToken: process.env.LLM_GATEWAY_OIDC_TOKEN !== undefined,",
      "    hasActionsReqToken: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN !== undefined,",
      "    hasDevLoopbackToken: process.env.ECC_DEV_LOOPBACK_TOKEN !== undefined,",
      "  };",
      '  fs.writeFileSync(process.env.ECC_E2E_WITNESS_PATH, JSON.stringify(witness), "utf8");',
      '  assert.fail("intentional RED failure after recording child env witness");',
      "});",
      "",
    ].join("\n");

    const gw = trackGw(
      await startGatewayProcess({
        oidc,
        allowedRepos: "org/repo",
        allowedWorkflows: "org/repo/.github/workflows/x.yml@refs/heads/main",
        scenario: {
          responses: [
            {
              matchAgent: "tdd-guide",
              content: JSON.stringify({
                files: [{ path: "test/env-scrub.test.mjs", content: testSource }],
              }),
              inputTokens: 60,
              outputTokens: 60,
              costUsd: 0.002,
            },
          ],
        },
      }),
    );

    const res = await runEccCli(
      [
        "tdd-red",
        "--repo",
        repo.dir,
        "--spec",
        specFile,
        "--out-manifest",
        path.join(outDir, "red-manifest.json"),
        "--out-telemetry",
        path.join(outDir, "telemetry-red.json"),
        "--test-command",
        "node --test",
      ],
      {
        env: {
          LLM_GATEWAY_URL: gw.baseUrl,
          LLM_GATEWAY_OIDC_TOKEN: await oidc.signToken(),
          ACTIONS_ID_TOKEN_REQUEST_URL: oidc.requestUrl,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: oidc.requestToken,
          ECC_DEV_LOOPBACK_TOKEN: "should-not-leak-to-child-test-process-123456",
          ECC_E2E_WITNESS_PATH: witnessPath,
          ECC_RUN_ID: "gate2-env-scrub",
        },
      },
    );

    assert.equal(res.status, 0, `tdd-red failed: ${res.stderr}`);
    assert.ok(fs.existsSync(witnessPath), "Expected child test process to write env witness");
    const witness = JSON.parse(fs.readFileSync(witnessPath, "utf8"));
    assert.deepEqual(witness, {
      hasGatewayOidcToken: false,
      hasActionsReqToken: false,
      hasDevLoopbackToken: false,
    });
  });
});
