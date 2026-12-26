#!/usr/bin/env node
/**
 * Standalone host-side Anti-Green-Fake RED Proof Gate.
 * Uses Node 22 standard library modules exclusively (zero external deps).
 *
 * Enforces:
 * 1. Valid `RedManifestSchema` JSON (`testFiles` non-empty, valid `planTasks`).
 * 2. Strict safe relative path validation (`^[A-Za-z0-9][A-Za-z0-9_./-]*$`),
 *    zero `..`, zero absolute paths, zero symlinks, test-file pattern match.
 * 3. Test-only git working-tree isolation (zero edits to production or config files).
 * 4. Zero skipped tests (`it.skip(`, `test.skip(`, etc.) in RED test files.
 * 5. Argv-safe `spawnSync(..., { shell: false })` proving RED tests fail (`exit != 0`).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SAFE_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9_./-]*$/;
const TEST_FILE_RE =
  /(^|\/)(test|tests|__tests__)\/|(\.test\.|\.spec\.|_test\.)/;
const SHELL_METACHAR_RE = /[;&|`$()<>\r\n\0]/;
const PROTECTED_ROOT_PATHS = Object.freeze([
  ".git/",
  ".github/",
  ".agentshield/",
  "hooks/",
  ".ecc/policies/",
  ".vscode/",
  ".husky/",
  ".devcontainer/",
]);
const PROTECTED_CONFIG_RE =
  /^(?:eslint|prettier|stylelint|commitlint|oxlint)\.config(?:\.[A-Za-z0-9_-]+)*\.(?:js|mjs|cjs|ts|mts|cts)$|^\.(?:eslintrc|prettierrc|stylelintrc|markdownlintrc)(?:\.[A-Za-z0-9_-]+)*\.(?:js|cjs|mjs|json|jsonc|yml|yaml|toml)$|^(?:\.?biome\.jsonc?|\.?ruff\.toml|\.shellcheckrc|\.(?:eslint|prettier|stylelint|markdownlint)ignore|\.markdownlint(?:-cli2)?\.(?:jsonc?|ya?ml|cjs|mjs)|\.eslintrc|\.prettierrc|\.stylelintrc|\.markdownlintrc)$/i;
const SKIPPED_TEST_PATTERNS = Object.freeze([
  /\bit\.skip\s*\(/,
  /\btest\.skip\s*\(/,
  /\bdescribe\.skip\s*\(/,
  /\bit\.only\s*\(/,
  /\btest\.only\s*\(/,
  /\bdescribe\.only\s*\(/,
  /\bit\.todo\s*\(/,
  /\btest\.todo\s*\(/,
  /\{[^{}]*\b(?:skip|todo)\s*:\s*true\b/,
  /\bxit\s*\(/,
  /\bxtest\s*\(/,
  /\bxdescribe\s*\(/,
  /\bpytest\.mark\.skip\b/,
  /\bt\.Skip\s*\(/,
]);

export function tokenizeCommandArgv(commandText) {
  if (typeof commandText !== "string" || commandText.trim().length === 0) {
    throw new Error("INVALID_TEST_COMMAND: test_command must be non-empty");
  }
  if (SHELL_METACHAR_RE.test(commandText)) {
    throw new Error(
      "UNSAFE_TEST_COMMAND: test_command contains forbidden shell metacharacters",
    );
  }

  const tokens = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < commandText.length; i += 1) {
    const ch = commandText[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (quote !== null) {
    throw new Error("INVALID_TEST_COMMAND: unterminated quote in test_command");
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    throw new Error("INVALID_TEST_COMMAND: parsed empty argv");
  }
  return tokens;
}

function validateSafeTestPath(canonicalRoot, rawPath, mustExist = true) {
  if (
    typeof rawPath !== "string" ||
    rawPath.length === 0 ||
    rawPath.includes("\0") ||
    rawPath.includes("\\") ||
    path.isAbsolute(rawPath) ||
    !SAFE_PATH_RE.test(rawPath)
  ) {
    throw new Error(
      `UNSAFE_TEST_PATH: "${String(rawPath)}" violates safe relative path pattern`,
    );
  }

  const segments = rawPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new Error(
      `UNSAFE_TEST_PATH: "${rawPath}" contains forbidden path traversal or empty segment`,
    );
  }

  for (const entry of PROTECTED_ROOT_PATHS) {
    const bare = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    if (rawPath === bare || rawPath.startsWith(entry)) {
      throw new Error(
        `PROTECTED_REPO_PATH: "${rawPath}" targets protected repository path "${entry}"`,
      );
    }
  }

  if (!TEST_FILE_RE.test(rawPath)) {
    throw new Error(
      `RED_NON_TEST_PATH: "${rawPath}" does not match allowed test file patterns`,
    );
  }

  const base = path.posix.basename(rawPath);
  const lowerBase = base.toLowerCase();
  if (
    lowerBase === ".env" ||
    (lowerBase.startsWith(".env.") && lowerBase !== ".env.example") ||
    PROTECTED_CONFIG_RE.test(base)
  ) {
    throw new Error(
      `PROTECTED_CONFIG_FILE: "${rawPath}" is a protected configuration file`,
    );
  }

  const resolved = path.resolve(canonicalRoot, rawPath);
  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;
  if (!resolved.startsWith(rootPrefix)) {
    throw new Error(
      `PATH_OUTSIDE_ROOT: "${rawPath}" escapes repository root`,
    );
  }

  let current = canonicalRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (err) {
      const code = err && typeof err === "object" ? err.code : undefined;
      if (code === "ENOENT" && !mustExist) {
        return resolved;
      }
      throw new Error(
        `MISSING_TEST_FILE: "${rawPath}" does not exist inside repository`,
      );
    }
    if (stat.isSymbolicLink()) {
      throw new Error(
        `SYMLINK_FORBIDDEN: "${rawPath}" traverses or points to a symbolic link`,
      );
    }
  }

  if (mustExist) {
    const finalStat = fs.lstatSync(resolved);
    if (!finalStat.isFile()) {
      throw new Error(
        `INVALID_TEST_FILE: "${rawPath}" must be a regular file`,
      );
    }
  }

  return resolved;
}

function validateManifest(manifestPath, canonicalRoot) {
  let rawText;
  try {
    rawText = fs.readFileSync(manifestPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`MANIFEST_READ_ERROR: ${msg}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`MANIFEST_INVALID_JSON: ${msg}`);
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error("MANIFEST_SCHEMA_ERROR: manifest must be a JSON object");
  }

  if (!Array.isArray(parsed.testFiles) || parsed.testFiles.length === 0) {
    throw new Error(
      "MANIFEST_SCHEMA_ERROR: testFiles must be a non-empty string array",
    );
  }

  if (!Array.isArray(parsed.planTasks)) {
    throw new Error("MANIFEST_SCHEMA_ERROR: planTasks must be an array");
  }

  const testFiles = [];
  const seen = new Set();
  for (const tf of parsed.testFiles) {
    const resolved = validateSafeTestPath(canonicalRoot, tf, true);
    const content = fs.readFileSync(resolved, "utf8");
    for (const pattern of SKIPPED_TEST_PATTERNS) {
      if (pattern.test(content)) {
        throw new Error(
          `SKIPPED_TEST_FORBIDDEN: RED test file "${tf}" contains skipped test directive (${pattern.source})`,
        );
      }
    }
    if (!seen.has(tf)) {
      seen.add(tf);
      testFiles.push(tf);
    }
  }

  for (const entry of parsed.planTasks) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.task !== "string" ||
      entry.task.trim().length === 0 ||
      typeof entry.testFile !== "string" ||
      entry.testFile.trim().length === 0
    ) {
      throw new Error(
        "MANIFEST_SCHEMA_ERROR: each planTasks entry requires non-empty task and testFile",
      );
    }
    validateSafeTestPath(canonicalRoot, entry.testFile, true);
  }

  return testFiles;
}

function verifyTestOnlyGitStatus(canonicalRoot, manifestPath) {
  const statusResult = spawnSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain",
      "-uall",
      "-z",
    ],
    {
      cwd: canonicalRoot,
      shell: false,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (statusResult.error || statusResult.status !== 0) {
    const detail = statusResult.error
      ? statusResult.error.message
      : statusResult.stderr.trim();
    throw new Error(`GIT_STATUS_FAILED: ${detail}`);
  }

  let canonicalManifest;
  try {
    canonicalManifest = fs.realpathSync(path.resolve(manifestPath));
  } catch {
    canonicalManifest = path.resolve(manifestPath);
  }
  const changedPaths = [];
  const tokens = statusResult.stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) {
      continue;
    }
    const xy = entry.slice(0, 2);
    const relPath = entry.slice(3);
    if (!relPath) {
      continue;
    }

    // Rename/copy entries emit an extra NUL-separated source path token: validate BOTH dest and source!
    let sourcePath = "";
    if (xy.includes("R") || xy.includes("C")) {
      sourcePath = tokens[i + 1] ?? "";
      i += 1;
      if (sourcePath) {
        validateSafeTestPath(canonicalRoot, sourcePath, false);
      }
    }

    const absPath = path.resolve(canonicalRoot, relPath);
    if (absPath === canonicalManifest) {
      continue;
    }

    const resolved = validateSafeTestPath(canonicalRoot, relPath, false);
    changedPaths.push({ relPath, resolved });
  }

  // Scan ALL changed/untracked test files (including non-manifest edits) for skipped/focused test directives
  for (const { relPath, resolved } of changedPaths) {
    try {
      const stat = fs.lstatSync(resolved);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) {
        continue;
      }
      const content = fs.readFileSync(resolved, "utf8");
      for (const pattern of SKIPPED_TEST_PATTERNS) {
        if (pattern.test(content)) {
          throw new Error(
            `SKIPPED_TEST_FORBIDDEN: modified test file "${relPath}" contains skipped/focused test directive (${pattern.source})`,
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("SKIPPED_TEST_FORBIDDEN")) {
        throw err;
      }
    }
  }
}

export function runRedProofGate({
  manifestPath,
  testCommand = "npm test --",
  issueNumber = "",
  repoPath = ".",
}) {
  const canonicalRoot = fs.realpathSync(path.resolve(repoPath));
  const resolvedManifest = path.resolve(manifestPath);

  const testFiles = validateManifest(resolvedManifest, canonicalRoot);
  verifyTestOnlyGitStatus(canonicalRoot, resolvedManifest);

  const argv = tokenizeCommandArgv(testCommand);
  const cmd = argv[0];
  const baseArgs = argv.slice(1);

  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;

  const testRun = spawnSync(cmd, [...baseArgs, ...testFiles], {
    cwd: canonicalRoot,
    shell: false,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 32 * 1024 * 1024,
    env: childEnv,
  });

  if (testRun.error) {
    throw new Error(
      `RED_RUNNER_ERROR: failed to execute "${cmd}": ${testRun.error.message}`,
    );
  }

  if (testRun.signal) {
    throw new Error(
      `RED_RUNNER_SIGNAL: test command terminated by signal ${testRun.signal}`,
    );
  }

  const exitCode = testRun.status;
  if (exitCode === 0) {
    throw new Error(
      "ANTI_GREEN_FAKE_TRIPPED: RED test suite exited 0; new tests MUST fail prior to GREEN implementation",
    );
  }

  if (typeof exitCode !== "number" || exitCode < 1) {
    throw new Error(
      `RED_RUNNER_ERROR: unexpected non-numeric exit status (${String(exitCode)})`,
    );
  }

  return {
    ok: true,
    testFileCount: testFiles.length,
    redExitCode: exitCode,
    issueNumber,
    testFiles,
  };
}

function writeGitHubOutputs(result) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    fs.appendFileSync(
      outputFile,
      `test_file_count=${result.testFileCount}\nred_exit_code=${result.redExitCode}\n`,
      "utf8",
    );
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    const issueLine = result.issueNumber
      ? `- Issue: \`#${result.issueNumber}\`\n`
      : "";
    const body = [
      "### ECC Anti-Green-Fake RED Proof Gate",
      "",
      issueLine.trimEnd(),
      `- Validated test files: \`${result.testFileCount}\``,
      `- Verified failing RED exit code: \`${result.redExitCode}\``,
      "- Status: `PASS (RED != 0 proven)`",
      "",
    ]
      .filter((line) => line !== "")
      .join("\n");
    fs.appendFileSync(summaryFile, `${body}\n`, "utf8");
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" },
      "test-command": { type: "string", default: "npm test --" },
      "issue-number": { type: "string", default: "" },
      repo: { type: "string", default: "." },
    },
    strict: true,
    allowPositionals: false,
  });

  const result = runRedProofGate({
    manifestPath: values.manifest ?? "",
    testCommand: values["test-command"] ?? "npm test --",
    issueNumber: values["issue-number"] ?? "",
    repoPath: values.repo ?? ".",
  });

  writeGitHubOutputs(result);
  process.stdout.write(
    `RED_PROOF_OK test_files=${result.testFileCount} red_exit_code=${result.redExitCode}\n`,
  );
}

let isMain = false;
try {
  isMain =
    Boolean(process.argv[1]) &&
    fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}

if (isMain) {
  try {
    main();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`RED_PROOF_FAIL: ${msg}\n`);
    process.exit(1);
  }
}
