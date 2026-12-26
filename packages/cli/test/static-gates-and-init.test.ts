import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import yaml from "js-yaml";
import {
  CliError,
  CliUsageError,
  runInit,
  runStaticGates,
} from "../dist/index.js";
import { createTempDir, removeTempDir } from "./helpers/stub-server.ts";

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.chmodSync(dir, 0o755);
    } catch {
      // Ignore if already removed
    }
    removeTempDir(dir);
  }
});

describe("static-gates — offline security & read-only enforcement", () => {
  it("passes on a clean read-only directory without writing inside --repo", () => {
    const repoDir = createTempDir("ecc-ro-repo-");
    tempDirs.push(repoDir);
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "src", "app.ts"),
      "export const ok = true;\n",
      "utf8",
    );
    // Binary file & invalid UTF-8 buffer & ignored dirs & symlink should be skipped safely
    fs.writeFileSync(
      path.join(repoDir, "logo.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]),
    );
    fs.writeFileSync(
      path.join(repoDir, "blob.dat"),
      Buffer.from([0xff, 0xfe, 0xfd, 0x80]),
    );
    fs.mkdirSync(path.join(repoDir, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "node_modules", "pkg", "ignored.txt"),
      `skip\u202Eme`,
      "utf8",
    );
    fs.symlinkSync(
      path.join(repoDir, "src", "app.ts"),
      path.join(repoDir, "link.ts"),
    );

    fs.chmodSync(path.join(repoDir, "src"), 0o555);
    fs.chmodSync(repoDir, 0o555);

    try {
      const result = runStaticGates({ repoDir });
      assert.equal(result.ok, true);
      assert.equal(result.violationCount, 0);
      assert.equal(result.scannedFiles, 1);
    } finally {
      fs.chmodSync(repoDir, 0o755);
      fs.chmodSync(path.join(repoDir, "src"), 0o755);
    }
  });

  it("detects workflow violations, composite action violations, BiDi chars, and diff anti-skip", () => {
    const repoDir = createTempDir("ecc-bad-repo-");
    tempDirs.push(repoDir);
    fs.mkdirSync(path.join(repoDir, ".github", "workflows"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "actions", "demo"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });

    fs.writeFileSync(
      path.join(repoDir, ".github", "workflows", "bad.yml"),
      `name: Bad\non: pull_request_target\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoDir, "actions", "demo", "action.yml"),
      `name: Demo\nruns:\n  using: composite\n  steps:\n    - uses: actions/cache@v4\n`,
      "utf8",
    );
    // Construct BiDi U+202E via escape so source file remains pure ASCII
    fs.writeFileSync(
      path.join(repoDir, "src", "trojan.ts"),
      `export const x = "safe\u202Eevil";\n`,
      "utf8",
    );

    const result = runStaticGates({
      repoDir,
      changedFiles: ["src/trojan.ts"],
      diff: "+it.skip('bypass', () => {});\n",
    });

    assert.equal(result.ok, false);
    assert.equal(result.scannedWorkflows, 2);
    const rules = new Set(result.violations.map((v) => v.rule));
    assert.ok(rules.has("WF02_NO_PULL_REQUEST_TARGET"));
    assert.ok(rules.has("WF03_PERSIST_CREDENTIALS"));
    assert.ok(rules.has("WF08_UNPINNED_ACTION"));
    assert.ok(rules.has("WF06_BANNED_ACTIONS_CACHE"));
    assert.ok(rules.has("UNICODE_UNSAFE_CHAR"));
    assert.ok(rules.has("SKIPPED_TEST_FORBIDDEN"));
  });

  it("rejects non-NONE ECC_ALLOWED_TOOLS on static-gates and nonexistent/file repo paths", () => {
    const repoDir = createTempDir("ecc-tools-repo-");
    tempDirs.push(repoDir);
    const aFile = path.join(repoDir, "file.txt");
    fs.writeFileSync(aFile, "hi", "utf8");

    assert.throws(
      () => runStaticGates({ repoDir, env: { ECC_ALLOWED_TOOLS: "Bash" } }),
      (err: unknown) => err instanceof CliError && err.code === "FORBIDDEN_TOOLS",
    );
    assert.throws(
      () => runStaticGates({ repoDir: path.join(repoDir, "missing") }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_REPO",
    );
    assert.throws(
      () => runStaticGates({ repoDir: aFile }),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_REPO",
    );
  });
});

describe("init — presets, static-gates self-validation & security rejections", () => {
  const validRef = "1234567890abcdef1234567890abcdef12345678";
  const validImage = `ghcr.io/example/ecc-ci-runner@sha256:${"b".repeat(64)}`;

  it("scaffolds minimal, review-only, and full presets that pass static-gates with 0 violations (AC-W1B-03)", () => {
    const expectedFiles: Record<"minimal" | "review-only" | "full", string[]> = {
      minimal: [".github/workflows/ecc-static-gates.yml", ".ecc/config.json"],
      "review-only": [".github/workflows/ecc-review.yml", ".ecc/config.json"],
      full: [
        ".github/workflows/ecc-plan.yml",
        ".github/workflows/ecc-tdd-implement.yml",
        ".github/workflows/ecc-review.yml",
        ".github/workflows/ecc-memory-compact.yml",
        ".ecc/config.json",
      ],
    };

    for (const preset of ["minimal", "review-only", "full"] as const) {
      const targetDir = createTempDir(`ecc-init-${preset}-`);
      tempDirs.push(targetDir);

      const res = runInit({
        targetDir,
        preset,
        owner: "example-org",
        ref: validRef,
        image: validImage,
        gatewayUrl: "https://gateway.example.com",
      });

      assert.equal(res.ok, true);
      assert.equal(res.preset, preset);
      assert.deepEqual(res.files, expectedFiles[preset]);

      for (const rel of res.files) {
        assert.ok(fs.existsSync(path.join(targetDir, rel)), `Missing ${rel}`);
      }

      const gateRes = runStaticGates({ repoDir: targetDir });
      assert.equal(
        gateRes.ok,
        true,
        `Preset ${preset} failed static-gates: ${JSON.stringify(gateRes.violations)}`,
      );
      assert.equal(gateRes.violationCount, 0);
    }
  });

  it("enforces least-privilege caller permissions and harden-runner egress allowlists across minimal and full presets", () => {
    const minimalDir = createTempDir("ecc-init-min-parity-");
    const fullDir = createTempDir("ecc-init-full-parity-");
    tempDirs.push(minimalDir, fullDir);

    runInit({
      targetDir: minimalDir,
      preset: "minimal",
      owner: "example-org",
      ref: validRef,
      image: validImage,
      gatewayUrl: "https://gateway.example.com",
    });

    const minYaml = yaml.load(
      fs.readFileSync(
        path.join(minimalDir, ".github/workflows/ecc-static-gates.yml"),
        "utf8",
      ),
      { schema: yaml.JSON_SCHEMA },
    ) as {
      jobs: {
        "static-gates": {
          steps: Array<{
            uses?: string;
            with?: { "egress-policy"?: string; "allowed-endpoints"?: string };
          }>;
        };
      };
    };
    const hardenStep = minYaml.jobs["static-gates"].steps.find((s) =>
      s.uses?.startsWith("step-security/harden-runner@"),
    );
    assert.ok(hardenStep, "minimal preset must include harden-runner step");
    assert.equal(hardenStep.with?.["egress-policy"], "block");
    const allowed = hardenStep.with?.["allowed-endpoints"] ?? "";
    assert.ok(allowed.includes("github.com:443"), "missing github.com:443");
    assert.ok(allowed.includes("ghcr.io:443"), "missing ghcr.io:443");
    assert.ok(
      allowed.includes("pkg-containers.githubusercontent.com:443"),
      "missing pkg-containers.githubusercontent.com:443",
    );

    runInit({
      targetDir: fullDir,
      preset: "full",
      owner: "example-org",
      ref: validRef,
      image: validImage,
      gatewayUrl: "https://gateway.example.com",
    });

    const tddYaml = yaml.load(
      fs.readFileSync(
        path.join(fullDir, ".github/workflows/ecc-tdd-implement.yml"),
        "utf8",
      ),
      { schema: yaml.JSON_SCHEMA },
    ) as {
      on: Record<string, unknown>;
      jobs: { "agent-tdd": { permissions: Record<string, string> } };
    };
    assert.deepEqual(tddYaml.jobs["agent-tdd"].permissions, {
      contents: "read",
      issues: "write",
      "pull-requests": "read",
      actions: "read",
      "id-token": "write",
    });
    assert.deepEqual(tddYaml.on.workflow_run, {
      workflows: ["CI"],
      types: ["completed"],
    });

    const memYaml = yaml.load(
      fs.readFileSync(
        path.join(fullDir, ".github/workflows/ecc-memory-compact.yml"),
        "utf8",
      ),
      { schema: yaml.JSON_SCHEMA },
    ) as {
      jobs: { "agent-memory": { permissions: Record<string, string> } };
    };
    assert.deepEqual(memYaml.jobs["agent-memory"].permissions, {
      contents: "read",
      "id-token": "write",
    });

    const planYaml = yaml.load(
      fs.readFileSync(
        path.join(fullDir, ".github/workflows/ecc-plan.yml"),
        "utf8",
      ),
      { schema: yaml.JSON_SCHEMA },
    ) as {
      jobs: { "agent-plan": { permissions: Record<string, string> } };
    };
    assert.deepEqual(planYaml.jobs["agent-plan"].permissions, {
      contents: "read",
      issues: "write",
      "id-token": "write",
    });

    const reviewYaml = yaml.load(
      fs.readFileSync(
        path.join(fullDir, ".github/workflows/ecc-review.yml"),
        "utf8",
      ),
      { schema: yaml.JSON_SCHEMA },
    ) as {
      jobs: { "agent-review": { permissions: Record<string, string> } };
    };
    assert.deepEqual(reviewYaml.jobs["agent-review"].permissions, {
      contents: "read",
      "pull-requests": "write",
      checks: "write",
      "security-events": "write",
      "id-token": "write",
    });
  });

  it("supports --dry-run, refuses overwrite without --force, and allows overwrite with --force", () => {
    const targetDir = createTempDir("ecc-init-force-");
    tempDirs.push(targetDir);

    const dry = runInit({
      targetDir,
      preset: "review-only",
      ref: validRef,
      image: validImage,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(
      fs.existsSync(path.join(targetDir, ".github/workflows/ecc-review.yml")),
      false,
    );

    runInit({
      targetDir,
      preset: "review-only",
      ref: validRef,
      image: validImage,
    });

    assert.throws(
      () =>
        runInit({
          targetDir,
          preset: "review-only",
          ref: validRef,
          image: validImage,
        }),
      (err: unknown) =>
        err instanceof CliError && err.code === "FILE_EXISTS" && err.exitCode === 1,
    );

    const forced = runInit({
      targetDir,
      preset: "review-only",
      ref: validRef,
      image: validImage,
      force: true,
    });
    assert.equal(forced.ok, true);
  });

  it("rejects mutable --ref, all-zeros --ref, unpinned --image, non-loopback http://, and symlink escapes (EC-04)", () => {
    const targetDir = createTempDir("ecc-init-bad-");
    tempDirs.push(targetDir);

    assert.throws(
      () => runInit({ targetDir, ref: "main" }),
      (err: unknown) =>
        err instanceof CliUsageError && err.code === "INVALID_REF" && err.exitCode === 2,
    );
    assert.throws(
      () => runInit({ targetDir, ref: "0".repeat(40) }),
      (err: unknown) =>
        err instanceof CliUsageError && err.code === "INVALID_REF" && err.exitCode === 2,
    );
    assert.throws(
      () => runInit({ targetDir, ref: validRef, image: "org/img:latest" }),
      (err: unknown) =>
        err instanceof CliUsageError && err.code === "INVALID_IMAGE" && err.exitCode === 2,
    );
    assert.throws(
      () =>
        runInit({
          targetDir,
          ref: validRef,
          image: validImage,
          gatewayUrl: "http://example.com",
        }),
      (err: unknown) =>
        err instanceof CliUsageError &&
        err.code === "INSECURE_GATEWAY_URL" &&
        err.exitCode === 2,
    );

    assert.throws(
      () =>
        runInit({
          targetDir,
          preset: "invalid-preset" as "minimal",
        }),
      (err: unknown) =>
        err instanceof CliUsageError && err.code === "INVALID_PRESET",
    );
    assert.throws(
      () =>
        runInit({
          targetDir,
          owner: "bad owner!",
        }),
      (err: unknown) =>
        err instanceof CliUsageError && err.code === "INVALID_OWNER",
    );

    // Default optional flags succeed and pass static-gates
    const defaultDir = createTempDir("ecc-init-defaults-");
    tempDirs.push(defaultDir);
    const defRes = runInit({ targetDir: defaultDir });
    assert.equal(defRes.preset, "review-only");
    assert.equal(runStaticGates({ repoDir: defaultDir }).ok, true);

    // Symlink escape inside targetDir/.github
    const escapeDir = createTempDir("ecc-escape-");
    tempDirs.push(escapeDir);
    fs.symlinkSync(escapeDir, path.join(targetDir, ".github"));
    assert.throws(
      () =>
        runInit({
          targetDir,
          preset: "minimal",
          ref: validRef,
          image: validImage,
        }),
      (err: unknown) =>
        err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
    );
  });
});
