import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { validateWorkflowSecurity } from "@ecc-github-agents/core";
import {
  assertDistBuilt,
  createTempGitRepo,
  removeDirSafe,
  runEccCli,
} from "./helpers/harness.mjs";

const VALID_REF = "1111111111111111111111111111111111111111";
const VALID_IMAGE = `ghcr.io/example-org/ecc-ci-runner@sha256:${"a".repeat(64)}`;
const VALID_GATEWAY_URL = "https://gateway.example.com";

describe("E2E Consumer Repo Adoption via compiled ecc-ci init & static-gates (AC-W2B-04)", () => {
  const dirsToClean = [];

  const trackRepo = () => {
    const repo = createTempGitRepo(
      {
        "package.json": '{"name":"consumer-app","version":"1.0.0"}\n',
        "README.md": "# Consumer App\n",
      },
      "ecc-e2e-consumer-",
    );
    dirsToClean.push(repo.dir);
    return repo;
  };

  before(() => {
    assertDistBuilt();
  });

  after(() => {
    for (const d of dirsToClean.splice(0)) {
      removeDirSafe(d);
    }
  });

  const presetExpectations = [
    {
      preset: "minimal",
      expectedFiles: [
        ".github/workflows/ecc-static-gates.yml",
        ".ecc/config.json",
      ],
    },
    {
      preset: "review-only",
      expectedFiles: [
        ".github/workflows/ecc-review.yml",
        ".ecc/config.json",
      ],
    },
    {
      preset: "full",
      expectedFiles: [
        ".github/workflows/ecc-plan.yml",
        ".github/workflows/ecc-tdd-implement.yml",
        ".github/workflows/ecc-review.yml",
        ".github/workflows/ecc-memory-compact.yml",
        ".ecc/config.json",
      ],
    },
  ];

  for (const { preset, expectedFiles } of presetExpectations) {
    it(`scaffolds "${preset}" preset and passes validateWorkflowSecurity + compiled ecc-ci static-gates with 0 violations`, async () => {
      const repo = trackRepo();

      // Dry-run must succeed without writing files
      const dryRes = await runEccCli([
        "init",
        "--target",
        repo.dir,
        "--preset",
        preset,
        "--owner",
        "example-org",
        "--ref",
        VALID_REF,
        "--image",
        VALID_IMAGE,
        "--gateway-url",
        VALID_GATEWAY_URL,
        "--dry-run",
      ]);
      assert.equal(dryRes.status, 0, dryRes.stderr);
      const dryPayload = JSON.parse(dryRes.stdout);
      assert.equal(dryPayload.dryRun, true);
      assert.deepEqual(dryPayload.files, expectedFiles);
      assert.equal(
        fs.existsSync(path.join(repo.dir, ".ecc/config.json")),
        false,
      );

      // Real init writes all expected files
      const initRes = await runEccCli([
        "init",
        "--target",
        repo.dir,
        "--preset",
        preset,
        "--owner",
        "example-org",
        "--ref",
        VALID_REF,
        "--image",
        VALID_IMAGE,
        "--gateway-url",
        VALID_GATEWAY_URL,
      ]);
      assert.equal(initRes.status, 0, initRes.stderr);
      const initPayload = JSON.parse(initRes.stdout);
      assert.equal(initPayload.ok, true);
      assert.deepEqual(initPayload.files, expectedFiles);

      for (const rel of expectedFiles) {
        const abs = path.join(repo.dir, rel);
        assert.ok(fs.existsSync(abs), `Missing scaffolded file: ${rel}`);
        if (rel.endsWith(".yml")) {
          const check = validateWorkflowSecurity(
            fs.readFileSync(abs, "utf8"),
            rel,
          );
          assert.equal(
            check.ok,
            true,
            `Generated workflow ${rel} failed validateWorkflowSecurity: ${JSON.stringify(check.violations)}`,
          );
        }
      }

      // Compiled ecc-ci static-gates (and leading "ecc-ci" OCI token normalization) pass with 0 violations
      const gateRes = await runEccCli(["static-gates", "--repo", repo.dir, "--json"]);
      assert.equal(gateRes.status, 0, gateRes.stderr);
      const gateJson = JSON.parse(gateRes.stdout);
      assert.equal(gateJson.ok, true);
      assert.equal(gateJson.violationCount, 0);

      const ociStyleGate = await runEccCli(["ecc-ci", "static-gates", "--repo", repo.dir]);
      assert.equal(ociStyleGate.status, 0, ociStyleGate.stderr);
      assert.match(ociStyleGate.stdout, /STATIC_GATES_OK/);
    });
  }

  it("enforces idempotent conflict rejection without --force and rejects unsafe --ref/--image/--gateway-url flags", async () => {
    const repo = trackRepo();
    const baseArgs = [
      "init",
      "--target",
      repo.dir,
      "--preset",
      "review-only",
      "--owner",
      "example-org",
      "--ref",
      VALID_REF,
      "--image",
      VALID_IMAGE,
      "--gateway-url",
      VALID_GATEWAY_URL,
    ];

    assert.equal((await runEccCli(baseArgs)).status, 0);

    // Second run without --force refuses overwrite (exit 1)
    const conflictRes = await runEccCli(baseArgs);
    assert.equal(conflictRes.status, 1);
    assert.match(conflictRes.stderr, /FILE_EXISTS/);

    // With --force succeeds
    assert.equal((await runEccCli([...baseArgs, "--force"])).status, 0);

    // Mutable --ref rejected (exit 2)
    const badRef = await runEccCli([
      "init",
      "--target",
      repo.dir,
      "--ref",
      "main",
      "--image",
      VALID_IMAGE,
    ]);
    assert.equal(badRef.status, 2);
    assert.match(badRef.stderr, /INVALID_REF/);

    // All-zeros --ref rejected (exit 2)
    const zeroRef = await runEccCli([
      "init",
      "--target",
      repo.dir,
      "--ref",
      "0".repeat(40),
      "--image",
      VALID_IMAGE,
    ]);
    assert.equal(zeroRef.status, 2);
    assert.match(zeroRef.stderr, /INVALID_REF/);

    // Unpinned --image rejected (exit 2)
    const badImage = await runEccCli([
      "init",
      "--target",
      repo.dir,
      "--ref",
      VALID_REF,
      "--image",
      "ghcr.io/example-org/ecc-ci-runner:latest",
    ]);
    assert.equal(badImage.status, 2);
    assert.match(badImage.stderr, /INVALID_IMAGE/);

    // Plaintext non-loopback HTTP gateway URL rejected (exit 2)
    const badUrl = await runEccCli([
      "init",
      "--target",
      repo.dir,
      "--ref",
      VALID_REF,
      "--image",
      VALID_IMAGE,
      "--gateway-url",
      "http://gateway.example.com",
    ]);
    assert.equal(badUrl.status, 2);
    assert.match(badUrl.stderr, /INSECURE_GATEWAY_URL/);
  });
});
