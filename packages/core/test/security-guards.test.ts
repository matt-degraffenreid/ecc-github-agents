import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertPathWithinRoot,
  checkConfigProtection,
  containsSecret,
  createLogger,
  isProtectedConfigBasename,
  isProtectedRepoPath,
  PathGuardError,
  redactSecrets,
  scanSkippedTests,
  scanUnicodeSafety,
  stripUnsafeUnicode,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UNICODE_FIXTURES_DIR = path.resolve(__dirname, "../../../fixtures/unicode");

describe("Unicode & BiDi safety", () => {
  it("blocks every BiDi and control payload from ASCII-safe JSON fixture and strips cleanly", () => {
    const fixture = JSON.parse(
      fs.readFileSync(
        path.join(UNICODE_FIXTURES_DIR, "bidi-and-controls.json"),
        "utf8",
      ),
    ) as {
      cases: Array<{
        name: string;
        expectedCodePoint: string;
        payload: string;
      }>;
    };

    for (const testCase of fixture.cases) {
      const scan = scanUnicodeSafety(testCase.payload, `${testCase.name}.ts`);
      assert.equal(scan.ok, false, `Expected ${testCase.name} to fail`);
      assert.ok(
        scan.violations.some((v) => v.codePoint === testCase.expectedCodePoint),
        `Expected ${testCase.expectedCodePoint} in ${testCase.name}`,
      );
      const stripped = stripUnsafeUnicode(testCase.payload);
      assert.equal(scanUnicodeSafety(stripped).ok, true);
    }
  });

  it("permits clean multi-byte UTF-8 text, tabs, and newlines", () => {
    const clean = fs.readFileSync(
      path.join(UNICODE_FIXTURES_DIR, "clean-utf8.txt"),
      "utf8",
    );
    const res = scanUnicodeSafety(clean, "clean-utf8.txt");
    assert.equal(res.ok, true);
    assert.equal(res.violations.length, 0);
  });
});

describe("Path boundary & symlink guard", () => {
  it("rejects prefix collisions (/root-evil against /root), traversal, null bytes, and excessive lengths", () => {
    assert.throws(
      () => assertPathWithinRoot("/root", "/root-evil"),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "PATH_OUTSIDE_ROOT",
    );

    assert.throws(
      () => assertPathWithinRoot("/workspace", "/workspace-evil/file.ts"),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "PATH_OUTSIDE_ROOT",
    );

    assert.throws(
      () => assertPathWithinRoot("/workspace", "../outside.ts"),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "PATH_OUTSIDE_ROOT",
    );

    assert.throws(
      () => assertPathWithinRoot("/workspace", "..\\outside.ts"),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "PATH_OUTSIDE_ROOT",
    );

    assert.throws(
      () => assertPathWithinRoot("/workspace", "src/a\0b.ts"),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "INVALID_PATH",
    );

    assert.throws(
      () => assertPathWithinRoot("/workspace", ""),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "INVALID_PATH",
    );

    assert.throws(
      () => assertPathWithinRoot("/workspace", "a".repeat(5000)),
      (err: unknown) =>
        err instanceof PathGuardError && err.code === "INVALID_PATH",
    );
  });

  it("allows valid nested paths and rejects symlinks inside root via lstatSync", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-path-guard-"));
    try {
      const nestedDir = path.join(tmpDir, ".ecc", "memory", "team");
      fs.mkdirSync(nestedDir, { recursive: true });
      const normalFile = path.join(nestedDir, "mem_safe.md");
      fs.writeFileSync(normalFile, "ok\n", "utf8");

      const resolved = assertPathWithinRoot(
        tmpDir,
        ".ecc/memory/team/mem_safe.md",
      );
      assert.equal(resolved, fs.realpathSync(normalFile));

      const futureFile = assertPathWithinRoot(tmpDir, "src/new-module.ts");
      assert.ok(futureFile.endsWith(path.join("src", "new-module.ts")));

      const symlinkPath = path.join(nestedDir, "mem_escape.md");
      fs.symlinkSync("/etc/hosts", symlinkPath);

      assert.throws(
        () =>
          assertPathWithinRoot(tmpDir, ".ecc/memory/team/mem_escape.md"),
        (err: unknown) =>
          err instanceof PathGuardError && err.code === "SYMLINK_FORBIDDEN",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Config-protection & anti-skip-test guard", () => {
  it("blocks root protected directories, nested ECC config basenames, .env.* (allowing .env.example), and symlinks", () => {
    assert.equal(isProtectedRepoPath(".github/workflows/ci.yml"), true);
    assert.equal(isProtectedRepoPath(".git/config"), true);
    assert.equal(isProtectedRepoPath(".github/CODEOWNERS"), true);
    assert.equal(isProtectedRepoPath(".agentshield/rules.json"), true);
    assert.equal(isProtectedRepoPath("hooks/pre-commit"), true);
    assert.equal(isProtectedRepoPath("src/index.ts"), false);

    assert.equal(isProtectedConfigBasename("packages/a/.eslintrc.json"), true);
    assert.equal(isProtectedConfigBasename("apps/web/eslint.config.mjs"), true);
    assert.equal(isProtectedConfigBasename("deep/biome.jsonc"), true);
    assert.equal(isProtectedConfigBasename("services/api/.env.production"), true);
    assert.equal(isProtectedConfigBasename(".env.example"), false);
    assert.equal(isProtectedConfigBasename("src/app.ts"), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-cfg-guard-"));
    try {
      const sym = path.join(tmpDir, "link.ts");
      fs.symlinkSync("/etc/hosts", sym);

      const res = checkConfigProtection(
        [
          "src/valid.ts",
          ".github/workflows/ci.yml",
          "packages/a/.eslintrc.json",
          "../outside.ts",
          "link.ts",
          "bad\0path",
        ],
        {
          "test/app.test.ts": "describe('x', () => { it.skip('bypass', () => {}); });",
        },
        { repoRoot: tmpDir },
      );

      assert.equal(res.ok, false);
      const rules = new Set(res.violations.map((v) => v.rule));
      assert.ok(rules.has("PROTECTED_REPO_PATH"));
      assert.ok(rules.has("PROTECTED_CONFIG_FILE"));
      assert.ok(rules.has("PATH_OUTSIDE_ROOT"));
      assert.ok(rules.has("SYMLINK_FORBIDDEN"));
      assert.ok(rules.has("INVALID_PATH"));
      assert.ok(rules.has("SKIPPED_TEST_FORBIDDEN"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("scans unified diffs strictly on added lines so removing it.skip() passes", () => {
    const removingSkip = [
      "diff --git a/test/a.test.ts b/test/a.test.ts",
      "--- a/test/a.test.ts",
      "+++ b/test/a.test.ts",
      "@@ -1,3 +1,3 @@",
      "-it.skip('old', () => {});",
      "+it('fixed', () => {});",
    ].join("\n");
    assert.equal(scanSkippedTests(removingSkip).length, 0);

    const addingSkip = [
      "diff --git a/test/a.test.ts b/test/a.test.ts",
      "--- a/test/a.test.ts",
      "+++ b/test/a.test.ts",
      "@@ -1,2 +1,4 @@",
      "+pytest.mark.skip(reason='flaky')",
      "+t.Skip(\"skipping\")",
    ].join("\n");
    const violations = scanSkippedTests(addingSkip);
    assert.equal(violations.length, 2);
    assert.equal(violations[0]?.file, "test/a.test.ts");

    const cleanRes = checkConfigProtection(
      ["src/clean.ts", ".env.example"],
      new Map([["test/clean.test.ts", "it('runs', () => {});"]]),
    );
    assert.equal(cleanRes.ok, true);
  });
});

describe("Secret redactor & structured JSON logger", () => {
  it("redacts dual-quote secrets, headers, query params, provider keys, and PEM blocks without leaking into logs", () => {
    // Dynamically assemble synthetic test tokens so no literal secrets live in repo source
    const ghToken = ["ghp", "_", "A".repeat(36)].join("");
    const antKey = ["sk", "-", "ant", "-", "api03", "_", "1234567890abcdef"].join("");
    const awsKey = ["AKIA", "0123456789ABCDEF"].join("");
    const pemHeader = ["-----BEGIN ", "RSA PRIVATE KEY", "-----"].join("");

    const sample = [
      `{"api_key": "double-quoted-secret-val"}`,
      `{'api_key': 'single-quoted-secret-val'}`,
      `Authorization: Bearer super_secret_jwt_token_value`,
      `Cookie: session=abc123def456`,
      `https://api.example.com/v1?access_token=qs_secret_987&foo=bar`,
      `token=${ghToken} anthropic=${antKey} aws=${awsKey}`,
      pemHeader,
    ].join("\n");

    assert.equal(containsSecret(sample), true);
    const { redacted, redactionCount } = redactSecrets(sample);
    assert.ok(redactionCount >= 8);
    for (const leaked of [
      "double-quoted-secret-val",
      "single-quoted-secret-val",
      "super_secret_jwt_token_value",
      "session=abc123def456",
      "qs_secret_987",
      ghToken,
      antKey,
      awsKey,
      pemHeader,
    ]) {
      assert.equal(
        redacted.includes(leaked),
        false,
        `Redacted output leaked ${leaked}`,
      );
    }

    // Idempotent on already-redacted text
    const secondPass = redactSecrets(redacted);
    assert.equal(secondPass.redactionCount, 0);

    // Structured JSON logger strips ANSI, omits sensitive keys & undefined, redacts values
    const infoChunks: string[] = [];
    const errChunks: string[] = [];
    const logger = createLogger({
      level: "info",
      component: "core-test",
      stream: { write: (c: string) => infoChunks.push(c) },
      errorStream: { write: (c: string) => errChunks.push(c) },
    });

    const circular: Record<string, unknown> = { ok: true };
    circular.self = circular;

    logger.debug("ignored_debug");
    logger.info("request_ok", {
      authorization: `Bearer ${ghToken}`,
      api_key: antKey,
      message: `\u001b[31mfailed with Bearer ${ghToken}\u001b[0m`,
      omitted: undefined,
      circular,
      nonFinite: Number.POSITIVE_INFINITY,
      nested: { a: { b: { c: { d: { e: { f: { g: "deep" } } } } } } },
      items: ["ok", undefined, 42, true, null],
      level: "spoofed",
    });
    logger.warn("warn_event", { detail: "rate_limited" });
    logger.error("request_err", {
      err: new PathGuardError("PATH_OUTSIDE_ROOT", `bad token ${ghToken}`),
    });
    logger.critical("fatal_startup", { reason: "config_invalid" });

    assert.equal(infoChunks.length, 2);
    assert.equal(errChunks.length, 2);

    const parsedInfo = JSON.parse(infoChunks[0] ?? "{}") as Record<
      string,
      unknown
    >;
    assert.equal(parsedInfo.level, "info");
    assert.equal(parsedInfo.component, "core-test");
    assert.equal("authorization" in parsedInfo, false);
    assert.equal("api_key" in parsedInfo, false);
    assert.equal("omitted" in parsedInfo, false);
    assert.equal(String(parsedInfo.message).includes("\u001b"), false);
    assert.equal(String(parsedInfo.message).includes(ghToken), false);

    const parsedWarn = JSON.parse(infoChunks[1] ?? "{}") as Record<
      string,
      unknown
    >;
    assert.equal(parsedWarn.level, "warn");

    const parsedErr = JSON.parse(errChunks[0] ?? "{}") as {
      level: string;
      err: { code: string; message: string };
    };
    assert.equal(parsedErr.level, "error");
    assert.equal(parsedErr.err.code, "PATH_OUTSIDE_ROOT");
    assert.equal(parsedErr.err.message.includes(ghToken), false);

    const parsedCrit = JSON.parse(errChunks[1] ?? "{}") as Record<
      string,
      unknown
    >;
    assert.equal(parsedCrit.level, "critical");

    // Also test relative traversal and string diff without repoRoot
    const noRootRes = checkConfigProtection(
      ["../outside.ts", "/etc/passwd"],
      "test.skip('bad', () => {});",
    );
    assert.equal(noRootRes.ok, false);
    assert.ok(noRootRes.violations.some((v) => v.rule === "PATH_OUTSIDE_ROOT"));
    assert.ok(
      noRootRes.violations.some((v) => v.rule === "SKIPPED_TEST_FORBIDDEN"),
    );
  });
});
