import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import yaml from "js-yaml";
import {
  createTempGitRepo,
  readRepoFile,
  REPO_ROOT,
  runGitIn,
} from "./helpers.mjs";

const GUARD_SCRIPT = path.join(
  REPO_ROOT,
  "actions/config-protection-guard/guard.mjs",
);
const RED_PROOF_SCRIPT = path.join(
  REPO_ROOT,
  "actions/red-proof-gate/red-proof.mjs",
);

function execGuard(repoDir, baseSha, extraEnv = {}) {
  return spawnSync(
    process.execPath,
    [GUARD_SCRIPT, `--base-sha=${baseSha}`, "--repo", repoDir],
    {
      shell: false,
      encoding: "utf8",
      env: { ...process.env, ...extraEnv },
    },
  );
}

function execRedProof(
  repoDir,
  manifestPath,
  testCommand = `${process.execPath} --test`,
  extraArgs = [],
  extraEnv = {},
) {
  return spawnSync(
    process.execPath,
    [
      RED_PROOF_SCRIPT,
      "--manifest",
      manifestPath,
      "--test-command",
      testCommand,
      "--repo",
      repoDir,
      ...extraArgs,
    ],
    {
      shell: false,
      encoding: "utf8",
      env: { ...process.env, ...extraEnv },
    },
  );
}

describe("AC-W1C-04: Composite Action Behavioral Verification (isolated temp git repos)", () => {
  it("config-protection-guard passes on clean repo and valid source/test/.env.example changes", () => {
    const repo = createTempGitRepo("ecc-guard-ok-");
    const outFile = path.join(repo.dir, "..", `out-${path.basename(repo.dir)}`);
    try {
      const cleanRes = execGuard(repo.dir, repo.baseSha, {
        GITHUB_OUTPUT: outFile,
      });
      assert.equal(cleanRes.status, 0, cleanRes.stderr);
      assert.match(fs.readFileSync(outFile, "utf8"), /checked_files_count=0/);

      fs.writeFileSync(
        path.join(repo.dir, "src/app.mjs"),
        "export function add(a, b) {\n  return Number(a) + Number(b);\n}\n",
      );
      fs.writeFileSync(
        path.join(repo.dir, ".env.example"),
        "LLM_GATEWAY_URL=https://gateway.example.com\n",
      );
      const validRes = execGuard(repo.dir, repo.baseSha);
      assert.equal(validRes.status, 0, validRes.stderr);
    } finally {
      fs.rmSync(outFile, { force: true });
      repo.cleanup();
    }
  });

  it("config-protection-guard blocks .eslintrc.json, nested eslint.config.mjs, .env.local, .github/workflows, symlinks, it.skip(, and flag injection", () => {
    // 1. Root .eslintrc.json
    const r1 = createTempGitRepo("ecc-guard-eslint-");
    try {
      fs.writeFileSync(path.join(r1.dir, ".eslintrc.json"), '{"rules":{}}\n');
      const res = execGuard(r1.dir, r1.baseSha);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /PROTECTED_CONFIG_FILE/);
    } finally {
      r1.cleanup();
    }

    // 2. Nested packages/sub/eslint.config.mjs + .env.local
    const r2 = createTempGitRepo("ecc-guard-nested-");
    try {
      fs.mkdirSync(path.join(r2.dir, "packages/sub"), { recursive: true });
      fs.writeFileSync(
        path.join(r2.dir, "packages/sub/eslint.config.mjs"),
        "export default [];\n",
      );
      fs.writeFileSync(path.join(r2.dir, ".env.local"), "FOO=bar\n");
      const res = execGuard(r2.dir, r2.baseSha);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /PROTECTED_CONFIG_FILE/);
    } finally {
      r2.cleanup();
    }

    // 3. Protected .github/workflows/ci.yml
    const r3 = createTempGitRepo("ecc-guard-wf-");
    try {
      fs.mkdirSync(path.join(r3.dir, ".github/workflows"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(r3.dir, ".github/workflows/ci.yml"),
        "name: tampered\n",
      );
      const res = execGuard(r3.dir, r3.baseSha);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /PROTECTED_REPO_PATH/);
    } finally {
      r3.cleanup();
    }

    // 4. Skipped test `it.skip(` in tracked diff
    const r4 = createTempGitRepo("ecc-guard-skip-");
    try {
      fs.appendFileSync(
        path.join(r4.dir, "test/app.test.mjs"),
        '\nit.skip("bypassed", () => {});\n',
      );
      const res = execGuard(r4.dir, r4.baseSha);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /SKIPPED_TEST_FORBIDDEN/);
    } finally {
      r4.cleanup();
    }

    // 5. Symlink forbidden
    const r5 = createTempGitRepo("ecc-guard-symlink-");
    try {
      fs.symlinkSync(
        path.join(r5.dir, "src/app.mjs"),
        path.join(r5.dir, "src/link.mjs"),
      );
      const res = execGuard(r5.dir, r5.baseSha);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /SYMLINK_FORBIDDEN/);
    } finally {
      r5.cleanup();
    }

    // 6. Git flag injection in --base-sha
    const r6 = createTempGitRepo("ecc-guard-ref-");
    try {
      const res = execGuard(r6.dir, "--exec=evil");
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /INVALID_BASE_SHA/);
    } finally {
      r6.cleanup();
    }

    // 7. Focused/todo/Node-22 option skips, .markdownlint.cjs, staged-only revert, and gitignored .env.local
    const skipPayloads = [
      'test.only("focused", () => {});',
      'it.only("focused", () => {});',
      'describe.only("focused", () => {});',
      'test.todo("deferred");',
      'it.todo("deferred");',
      'test("node22", { skip: true }, () => {});',
      'test("node22", { todo: true }, () => {});',
    ];
    for (const snippet of skipPayloads) {
      const rSkip = createTempGitRepo("ecc-guard-skip-ext-");
      try {
        fs.appendFileSync(
          path.join(rSkip.dir, "test/app.test.mjs"),
          `\n${snippet}\n`,
        );
        const res = execGuard(rSkip.dir, rSkip.baseSha);
        assert.notEqual(res.status, 0, `Expected guard to block: ${snippet}`);
        assert.match(res.stderr, /SKIPPED_TEST_FORBIDDEN/);
      } finally {
        rSkip.cleanup();
      }
    }

    const rStaged = createTempGitRepo("ecc-guard-staged-skip-");
    try {
      const target = path.join(rStaged.dir, "test/app.test.mjs");
      const orig = fs.readFileSync(target, "utf8");
      fs.writeFileSync(target, `${orig}\nit.skip("staged-only", () => {});\n`);
      runGitIn(rStaged.dir, ["add", "test/app.test.mjs"]);
      fs.writeFileSync(target, orig);
      const res = execGuard(rStaged.dir, rStaged.baseSha);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /SKIPPED_TEST_FORBIDDEN/);
    } finally {
      rStaged.cleanup();
    }

    const rMdAndEnv = createTempGitRepo("ecc-guard-md-env-");
    try {
      fs.writeFileSync(path.join(rMdAndEnv.dir, ".gitignore"), ".env*\n");
      runGitIn(rMdAndEnv.dir, ["add", ".gitignore"]);
      runGitIn(rMdAndEnv.dir, ["commit", "-m", "chore: ignore env"]);
      const sha = runGitIn(rMdAndEnv.dir, ["rev-parse", "HEAD"]);
      fs.writeFileSync(path.join(rMdAndEnv.dir, ".env.local"), "K=V\n");
      const envRes = execGuard(rMdAndEnv.dir, sha);
      assert.notEqual(envRes.status, 0);
      assert.match(envRes.stderr, /PROTECTED_CONFIG_FILE/);
      fs.rmSync(path.join(rMdAndEnv.dir, ".env.local"));

      for (const cfg of [".markdownlint.cjs", ".markdownlint-cli2.cjs"]) {
        fs.writeFileSync(path.join(rMdAndEnv.dir, cfg), "module.exports={};\n");
        const cfgRes = execGuard(rMdAndEnv.dir, sha);
        assert.notEqual(cfgRes.status, 0, `Expected ${cfg} blocked`);
        assert.match(cfgRes.stderr, /PROTECTED_CONFIG_FILE/);
        fs.rmSync(path.join(rMdAndEnv.dir, cfg));
      }
    } finally {
      rMdAndEnv.cleanup();
    }
  });

  it("red-proof-gate passes on failing RED test (RED != 0) and trips Anti-Green-Fake on passing RED test", () => {
    const repoFail = createTempGitRepo("ecc-red-fail-");
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-red-out-"));
    try {
      fs.writeFileSync(
        path.join(repoFail.dir, "test/new-feature.test.mjs"),
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("must fail before implementation", () => {\n  assert.equal(1, 2);\n});\n',
      );
      const manifestPath = path.join(outDir, "red-manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          testFiles: ["test/new-feature.test.mjs"],
          planTasks: [
            {
              task: "Implement feature",
              testFile: "test/new-feature.test.mjs",
            },
          ],
        }),
      );
      const ghOut = path.join(outDir, "github_output.txt");
      const res = execRedProof(
        repoFail.dir,
        manifestPath,
        `${process.execPath} --test`,
        ["--issue-number", "42"],
        { GITHUB_OUTPUT: ghOut },
      );
      assert.equal(res.status, 0, res.stderr);
      const outContent = fs.readFileSync(ghOut, "utf8");
      assert.match(outContent, /test_file_count=1/);
      assert.match(outContent, /red_exit_code=1/);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
      repoFail.cleanup();
    }

    const repoPass = createTempGitRepo("ecc-red-pass-");
    const outDirPass = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-red-out-"));
    try {
      fs.writeFileSync(
        path.join(repoPass.dir, "test/fake-green.test.mjs"),
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("tautology passes without code", () => {\n  assert.equal(1, 1);\n});\n',
      );
      const manifestPath = path.join(outDirPass, "red-manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          testFiles: ["test/fake-green.test.mjs"],
          planTasks: [
            { task: "Fake task", testFile: "test/fake-green.test.mjs" },
          ],
        }),
      );
      const res = execRedProof(repoPass.dir, manifestPath);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /ANTI_GREEN_FAKE_TRIPPED/);
    } finally {
      fs.rmSync(outDirPass, { recursive: true, force: true });
      repoPass.cleanup();
    }
  });

  it("red-proof-gate rejects shell injection, traversal, non-test edits, skipped tests, symlinks, and nested protected configs", () => {
    const repo = createTempGitRepo("ecc-red-neg-");
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-red-neg-out-"));
    try {
      // 1. Shell injection in testFiles (`; rm -rf /`)
      const m1 = path.join(outDir, "m1.json");
      fs.writeFileSync(
        m1,
        JSON.stringify({
          testFiles: ["test/a.test.mjs; echo pwned"],
          planTasks: [],
        }),
      );
      const r1 = execRedProof(repo.dir, m1);
      assert.notEqual(r1.status, 0);
      assert.match(r1.stderr, /UNSAFE_TEST_PATH/);

      // 2. Traversal (`../escape.test.mjs`)
      const m2 = path.join(outDir, "m2.json");
      fs.writeFileSync(
        m2,
        JSON.stringify({ testFiles: ["../escape.test.mjs"], planTasks: [] }),
      );
      const r2 = execRedProof(repo.dir, m2);
      assert.notEqual(r2.status, 0);
      assert.match(r2.stderr, /UNSAFE_TEST_PATH/);

      // 3. Shell metacharacter in --test-command
      const m3 = path.join(outDir, "m3.json");
      fs.writeFileSync(
        path.join(repo.dir, "test/fail.test.mjs"),
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("fail", () => assert.equal(1, 2));\n',
      );
      fs.writeFileSync(
        m3,
        JSON.stringify({ testFiles: ["test/fail.test.mjs"], planTasks: [] }),
      );
      const r3 = execRedProof(
        repo.dir,
        m3,
        `${process.execPath} --test; echo pwned`,
      );
      assert.notEqual(r3.status, 0);
      assert.match(r3.stderr, /UNSAFE_TEST_COMMAND/);

      // 4. Production file modified during RED phase
      fs.appendFileSync(path.join(repo.dir, "src/app.mjs"), "\n// edited\n");
      const r4 = execRedProof(repo.dir, m3);
      assert.notEqual(r4.status, 0);
      assert.match(r4.stderr, /RED_NON_TEST_PATH/);
      runGitIn(repo.dir, ["checkout", "--", "src/app.mjs"]);

      // 5. Skipped test in RED file
      fs.writeFileSync(
        path.join(repo.dir, "test/skip.test.mjs"),
        'import { test } from "node:test";\ntest.skip("skipped", () => {});\n',
      );
      const m5 = path.join(outDir, "m5.json");
      fs.writeFileSync(
        m5,
        JSON.stringify({ testFiles: ["test/skip.test.mjs"], planTasks: [] }),
      );
      const r5 = execRedProof(repo.dir, m5);
      assert.notEqual(r5.status, 0);
      assert.match(r5.stderr, /SKIPPED_TEST_FORBIDDEN/);
      fs.rmSync(path.join(repo.dir, "test/skip.test.mjs"), { force: true });

      // 6. Symlinked test file rejected
      fs.symlinkSync(
        path.join(repo.dir, "test/fail.test.mjs"),
        path.join(repo.dir, "test/symlink.test.mjs"),
      );
      const m6 = path.join(outDir, "m6.json");
      fs.writeFileSync(
        m6,
        JSON.stringify({ testFiles: ["test/symlink.test.mjs"], planTasks: [] }),
      );
      const r6 = execRedProof(repo.dir, m6);
      assert.notEqual(r6.status, 0);
      assert.match(r6.stderr, /SYMLINK_FORBIDDEN/);
      fs.rmSync(path.join(repo.dir, "test/symlink.test.mjs"), { force: true });

      // 7. Protected config nested inside test/ (incl. .markdownlint.cjs & .markdownlint-cli2.cjs) rejected
      for (const cfg of [
        "test/.eslintrc.json",
        "test/.markdownlint.cjs",
        "test/.markdownlint-cli2.cjs",
      ]) {
        fs.writeFileSync(path.join(repo.dir, cfg), "module.exports={};\n");
        const rCfg = execRedProof(repo.dir, m3);
        assert.notEqual(rCfg.status, 0, `Expected ${cfg} blocked`);
        assert.match(rCfg.stderr, /PROTECTED_CONFIG_FILE/);
        fs.rmSync(path.join(repo.dir, cfg));
      }

      // 8. Protected hooks/ directory blocked during RED phase
      fs.mkdirSync(path.join(repo.dir, "hooks"), { recursive: true });
      fs.writeFileSync(
        path.join(repo.dir, "hooks/evil.test.mjs"),
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("x", () => assert.equal(1, 2));\n',
      );
      const mHook = path.join(outDir, "mhook.json");
      fs.writeFileSync(
        mHook,
        JSON.stringify({ testFiles: ["hooks/evil.test.mjs"], planTasks: [] }),
      );
      const rHook = execRedProof(repo.dir, mHook);
      assert.notEqual(rHook.status, 0);
      assert.match(rHook.stderr, /PROTECTED_REPO_PATH/);
      fs.rmSync(path.join(repo.dir, "hooks"), { recursive: true, force: true });

      // 9. Focused/todo/Node-22 skip directives & non-manifest modified test with it.skip(
      for (const directive of [
        'test.only("x", () => {});',
        'test.todo("x");',
        'test("x", { skip: true }, () => {});',
      ]) {
        fs.writeFileSync(
          path.join(repo.dir, "test/opt-skip.test.mjs"),
          `import { test } from "node:test";\n${directive}\n`,
        );
        const mOpt = path.join(outDir, "mopt.json");
        fs.writeFileSync(
          mOpt,
          JSON.stringify({
            testFiles: ["test/opt-skip.test.mjs"],
            planTasks: [],
          }),
        );
        const rOpt = execRedProof(repo.dir, mOpt);
        assert.notEqual(rOpt.status, 0);
        assert.match(rOpt.stderr, /SKIPPED_TEST_FORBIDDEN/);
        fs.rmSync(path.join(repo.dir, "test/opt-skip.test.mjs"));
      }

      const baseTest = path.join(repo.dir, "test/app.test.mjs");
      const baseTestOrig = fs.readFileSync(baseTest, "utf8");
      fs.writeFileSync(
        baseTest,
        `${baseTestOrig}\nit.skip("unmanifested", () => {});\n`,
      );
      const rUnman = execRedProof(repo.dir, m3);
      assert.notEqual(rUnman.status, 0);
      assert.match(rUnman.stderr, /SKIPPED_TEST_FORBIDDEN/);
      fs.writeFileSync(baseTest, baseTestOrig);

      // 10. Git rename source-path bypass (`git mv .github/workflows/ci.yml test/ci.test.yml`)
      fs.mkdirSync(path.join(repo.dir, ".github/workflows"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(repo.dir, ".github/workflows/ci.yml"),
        "name: ci\n",
      );
      runGitIn(repo.dir, ["add", ".github/workflows/ci.yml"]);
      runGitIn(repo.dir, ["commit", "-m", "chore: add workflow"]);
      runGitIn(repo.dir, [
        "mv",
        ".github/workflows/ci.yml",
        "test/ci.test.yml",
      ]);
      const rRename = execRedProof(repo.dir, m3);
      assert.notEqual(rRename.status, 0);
      assert.match(rRename.stderr, /UNSAFE_TEST_PATH|PROTECTED_REPO_PATH/);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
      repo.cleanup();
    }
  });

  it("static-gates composite action rejects unpinned ecc_image digests before invoking docker", () => {
    const actionDoc = yaml.load(
      readRepoFile("actions/static-gates/action.yml"),
      { schema: yaml.JSON_SCHEMA },
    );
    const runBody = actionDoc.runs.steps[0].run;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-static-act-"));
    try {
      const scriptPath = path.join(tmpDir, "run.sh");
      fs.writeFileSync(scriptPath, runBody, "utf8");
      const res = spawnSync("bash", [scriptPath], {
        shell: false,
        encoding: "utf8",
        env: {
          ...process.env,
          INPUT_MODE: "docker",
          INPUT_REPO_PATH: tmpDir,
          INPUT_ECC_IMAGE: "ghcr.io/example/ecc-ci:latest",
          ACTION_PATH: path.join(REPO_ROOT, "actions/static-gates"),
        },
      });
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /UNPINNED_ECC_IMAGE/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
