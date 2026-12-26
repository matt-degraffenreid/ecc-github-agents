#!/usr/bin/env node
/**
 * Standalone host-side Config-Protection & Anti-Skip-Test Guard.
 * Uses Node 22 standard library modules exclusively so external consumer repos
 * can execute this composite action without installing node_modules.
 *
 * Maintains 100% rule parity with `@ecc-github-agents/core` `config-protection.ts`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const MAX_PATH_LENGTH = 4096;
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/~^@-]{1,128}$/;

export const PROTECTED_ROOT_PATHS = Object.freeze([
  ".git/",
  ".github/workflows/",
  ".github/CODEOWNERS",
  ".agentshield/",
  "hooks/",
]);

export const PROTECTED_CONFIG_BASENAMES = Object.freeze([
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".prettierrc",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "biome.json",
  "biome.jsonc",
  ".biome.json",
  ".biome.jsonc",
  ".ruff.toml",
  "ruff.toml",
  ".shellcheckrc",
  ".stylelintrc",
  ".stylelintrc.json",
  ".stylelintrc.yml",
  ".stylelintrc.yaml",
  ".stylelintrc.js",
  ".stylelintrc.cjs",
  ".stylelintrc.mjs",
  "stylelint.config.js",
  "stylelint.config.cjs",
  "stylelint.config.mjs",
  "stylelint.config.ts",
  "stylelint.config.mts",
  "stylelint.config.cts",
  ".markdownlint.json",
  ".markdownlint.jsonc",
  ".markdownlint.yaml",
  ".markdownlint.yml",
  ".markdownlint.cjs",
  ".markdownlint.mjs",
  ".markdownlintrc",
  ".markdownlint-cli2.jsonc",
  ".markdownlint-cli2.yaml",
  ".markdownlint-cli2.cjs",
  ".markdownlint-cli2.mjs",
  ".eslintignore",
  ".prettierignore",
  ".stylelintignore",
  ".markdownlintignore",
]);

const PROTECTED_BASENAME_SET = new Set(
  PROTECTED_CONFIG_BASENAMES.map((entry) => entry.toLowerCase()),
);

export const PROTECTED_CONFIG_PATTERNS = Object.freeze([
  /^(eslint|prettier|stylelint|commitlint|oxlint)\.config(\.[A-Za-z0-9_-]+)*\.(js|mjs|cjs|ts|mts|cts)$/i,
  /^\.(eslintrc|prettierrc|stylelintrc|markdownlintrc)(\.[A-Za-z0-9_-]+)*\.(js|cjs|mjs|json|jsonc|yml|yaml|toml)$/i,
]);

export const SKIPPED_TEST_PATTERNS = Object.freeze([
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

function normalizeRelPosix(filePath) {
  return filePath
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+/g, "/");
}

function isProtectedRepoPath(relPath) {
  const norm = normalizeRelPosix(relPath);
  for (const entry of PROTECTED_ROOT_PATHS) {
    if (entry.endsWith("/")) {
      const bare = entry.slice(0, -1);
      if (norm === bare || norm.startsWith(entry)) {
        return true;
      }
    } else if (norm === entry) {
      return true;
    }
  }
  return false;
}

function isProtectedConfigBasename(filePath) {
  const norm = filePath.replace(/\\/g, "/");
  const base = path.posix.basename(norm);
  const lower = base.toLowerCase();

  if (lower === ".env.example") {
    return false;
  }
  if (lower === ".env" || lower.startsWith(".env.")) {
    return true;
  }
  if (PROTECTED_BASENAME_SET.has(lower)) {
    return true;
  }
  return PROTECTED_CONFIG_PATTERNS.some((re) => re.test(base));
}

function runGit(repoRoot, args) {
  const result = spawnSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
    {
      cwd: repoRoot,
      shell: false,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error) {
    throw new Error(`git failed: ${result.error.message}`);
  }
  return result;
}

function parseNulList(stdout) {
  if (!stdout) {
    return [];
  }
  return stdout.split("\0").filter((entry) => entry.length > 0);
}

function validatePathContainmentAndSymlinks(canonicalRoot, rawFile) {
  if (
    typeof rawFile !== "string" ||
    rawFile.length === 0 ||
    rawFile.includes("\0") ||
    rawFile.length > MAX_PATH_LENGTH
  ) {
    return {
      rule: "INVALID_PATH",
      file: String(rawFile),
      message: "Path is empty, contains a null byte, or exceeds length bounds",
    };
  }

  if (
    path.isAbsolute(rawFile) ||
    /^[A-Za-z]:[\\/]/.test(rawFile) ||
    /(?:^|\\)\.\.(?:\\|$)/.test(rawFile)
  ) {
    return {
      rule: "PATH_OUTSIDE_ROOT",
      file: rawFile,
      message: `Path "${rawFile}" escapes repository root`,
    };
  }

  const resolved = path.resolve(canonicalRoot, rawFile);
  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;

  if (resolved !== canonicalRoot && !resolved.startsWith(rootPrefix)) {
    return {
      rule: "PATH_OUTSIDE_ROOT",
      file: rawFile,
      message: `Resolved path "${resolved}" escapes repository root`,
    };
  }

  const relative = path.relative(canonicalRoot, resolved);
  if (relative.length > 0) {
    const segments = relative.split(path.sep).filter((s) => s.length > 0);
    let current = canonicalRoot;
    for (const segment of segments) {
      current = path.join(current, segment);
      try {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) {
          return {
            rule: "SYMLINK_FORBIDDEN",
            file: rawFile,
            message: `Symbolic link is forbidden at "${rawFile}"`,
          };
        }
      } catch (err) {
        const code = err && typeof err === "object" ? err.code : undefined;
        if (code === "ELOOP") {
          return {
            rule: "SYMLINK_FORBIDDEN",
            file: rawFile,
            message: `Symbolic link loop detected at "${rawFile}"`,
          };
        }
        break;
      }
    }
  }

  return null;
}

function detectRawGitSymlinks(rawStdout) {
  const symlinks = new Set();
  if (!rawStdout) {
    return symlinks;
  }
  const tokens = rawStdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const header = tokens[i] ?? "";
    if (!header.startsWith(":")) {
      continue;
    }
    const parts = header.slice(1).split(" ");
    const newMode = parts[1] ?? "";
    const status = parts[4] ?? "";
    const filePath = tokens[i + 1] ?? "";
    if (status.startsWith("R") || status.startsWith("C")) {
      const destPath = tokens[i + 2] ?? "";
      if (newMode === "120000" && destPath) {
        symlinks.add(destPath);
      }
      i += 2;
    } else {
      if (newMode === "120000" && filePath) {
        symlinks.add(filePath);
      }
      i += 1;
    }
  }
  return symlinks;
}

function scanUnifiedDiffForSkippedTests(diffText) {
  const violations = [];
  if (!diffText) {
    return violations;
  }
  const lines = diffText.split(/\r?\n/);
  let currentFile = "<diff>";

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice("+++ b/".length).trim();
      continue;
    }
    if (rawLine.startsWith("+++ ") || rawLine.startsWith("--- ")) {
      continue;
    }
    if (!rawLine.startsWith("+")) {
      continue;
    }
    const addedLine = rawLine.slice(1);
    for (const pattern of SKIPPED_TEST_PATTERNS) {
      if (pattern.test(addedLine)) {
        violations.push({
          rule: "SKIPPED_TEST_FORBIDDEN",
          file: currentFile,
          line: i + 1,
          message: `Skipped test directive matched (${pattern.source})`,
        });
        break;
      }
    }
  }

  return violations;
}

function scanPlainFileForSkippedTests(content, relFile) {
  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    for (const pattern of SKIPPED_TEST_PATTERNS) {
      if (pattern.test(lineText)) {
        violations.push({
          rule: "SKIPPED_TEST_FORBIDDEN",
          file: relFile,
          line: i + 1,
          message: `Skipped test directive matched (${pattern.source})`,
        });
        break;
      }
    }
  }
  return violations;
}

export function runConfigProtectionGuard({ baseSha, repoPath }) {
  if (
    typeof baseSha !== "string" ||
    baseSha.length === 0 ||
    baseSha.startsWith("-") ||
    !SAFE_GIT_REF_RE.test(baseSha)
  ) {
    throw new Error(`INVALID_BASE_SHA: invalid base_sha "${String(baseSha)}"`);
  }

  const canonicalRoot = fs.realpathSync(path.resolve(repoPath || "."));

  const verifyRef = runGit(canonicalRoot, [
    "rev-parse",
    "--verify",
    `${baseSha}^{commit}`,
  ]);
  if (verifyRef.status !== 0) {
    throw new Error(
      `INVALID_BASE_SHA: base commit "${baseSha}" cannot be resolved`,
    );
  }

  const committed = runGit(canonicalRoot, [
    "diff",
    "--name-only",
    "-z",
    baseSha,
    "HEAD",
  ]);
  if (committed.status !== 0) {
    throw new Error(`GIT_DIFF_FAILED: ${committed.stderr.trim()}`);
  }

  const staged = runGit(canonicalRoot, [
    "diff",
    "--cached",
    "--name-only",
    "-z",
  ]);
  const unstaged = runGit(canonicalRoot, ["diff", "--name-only", "-z"]);
  const untracked = runGit(canonicalRoot, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const ignoredEntries = runGit(canonicalRoot, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "-z",
  ]);
  const ignoredEnvFiles = parseNulList(ignoredEntries.stdout).filter((rel) => {
    if (rel.endsWith("/")) return false;
    const base = path.posix.basename(rel.replace(/\\/g, "/")).toLowerCase();
    return base === ".env" || (base.startsWith(".env.") && base !== ".env.example");
  });

  const untrackedFiles = parseNulList(untracked.stdout);
  const allFiles = [
    ...new Set([
      ...parseNulList(committed.stdout),
      ...parseNulList(staged.stdout),
      ...parseNulList(unstaged.stdout),
      ...untrackedFiles,
      ...ignoredEnvFiles,
    ]),
  ].sort();

  const rawCommitted = runGit(canonicalRoot, [
    "diff",
    "--raw",
    "-z",
    baseSha,
    "HEAD",
  ]);
  const rawWorking = runGit(canonicalRoot, ["diff", "--raw", "-z", baseSha]);
  const rawStaged = runGit(canonicalRoot, ["diff", "--cached", "--raw", "-z"]);
  const gitSymlinks = new Set([
    ...detectRawGitSymlinks(rawCommitted.stdout),
    ...detectRawGitSymlinks(rawWorking.stdout),
    ...detectRawGitSymlinks(rawStaged.stdout),
  ]);

  const violations = [];

  for (const relFile of allFiles) {
    const boundaryViolation = validatePathContainmentAndSymlinks(
      canonicalRoot,
      relFile,
    );
    if (boundaryViolation) {
      violations.push(boundaryViolation);
      continue;
    }

    if (gitSymlinks.has(relFile)) {
      violations.push({
        rule: "SYMLINK_FORBIDDEN",
        file: relFile,
        message: `Git tree contains forbidden symlink entry "${relFile}"`,
      });
      continue;
    }

    if (isProtectedRepoPath(relFile)) {
      violations.push({
        rule: "PROTECTED_REPO_PATH",
        file: relFile,
        message: `Modification of protected repository path "${normalizeRelPosix(relFile)}" is forbidden`,
      });
      continue;
    }

    if (isProtectedConfigBasename(relFile)) {
      violations.push({
        rule: "PROTECTED_CONFIG_FILE",
        file: relFile,
        message: `Modification of protected config file "${path.posix.basename(relFile.replace(/\\/g, "/"))}" is forbidden`,
      });
    }
  }

  // Scan added lines across committed, staged (--cached), and working tree diffs against baseSha
  const seenSkipKeys = new Set();
  const addSkipViolations = (list) => {
    for (const v of list) {
      const key = `${v.rule}::${v.file}::${v.line ?? ""}`;
      if (!seenSkipKeys.has(key)) {
        seenSkipKeys.add(key);
        violations.push(v);
      }
    }
  };
  for (const diffArgs of [
    ["diff", "--unified=0", "--no-color", baseSha],
    ["diff", "--cached", "--unified=0", "--no-color"],
    ["diff", "--unified=0", "--no-color", baseSha, "HEAD"],
  ]) {
    const res = runGit(canonicalRoot, diffArgs);
    if (res.status === 0) {
      addSkipViolations(scanUnifiedDiffForSkippedTests(res.stdout));
    }
  }

  // Also scan untracked text files for skipped tests
  for (const relFile of untrackedFiles) {
    const absPath = path.resolve(canonicalRoot, relFile);
    try {
      const stat = fs.lstatSync(absPath);
      if (
        stat.isSymbolicLink() ||
        !stat.isFile() ||
        stat.size > MAX_SCAN_FILE_BYTES
      ) {
        continue;
      }
      const buf = fs.readFileSync(absPath);
      if (buf.includes(0)) {
        continue;
      }
      violations.push(
        ...scanPlainFileForSkippedTests(buf.toString("utf8"), relFile),
      );
    } catch {
      // Unreadable untracked path already handled by containment/lstat checks
    }
  }

  return {
    ok: violations.length === 0,
    checkedFilesCount: allFiles.length,
    violations,
  };
}

function writeGitHubOutputs(result) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    fs.appendFileSync(
      outputFile,
      `checked_files_count=${result.checkedFilesCount}\n`,
      "utf8",
    );
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    const lines = [
      "### ECC Config-Protection & Anti-Skip-Test Guard",
      "",
      `- Files checked: \`${result.checkedFilesCount}\``,
      `- Violations: \`${result.violations.length}\``,
      `- Status: \`${result.ok ? "PASS" : "FAIL"}\``,
      "",
    ];
    fs.appendFileSync(summaryFile, `${lines.join("\n")}\n`, "utf8");
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      "base-sha": { type: "string" },
      repo: { type: "string", default: "." },
    },
    strict: true,
    allowPositionals: false,
  });

  const result = runConfigProtectionGuard({
    baseSha: values["base-sha"] ?? "",
    repoPath: values.repo ?? ".",
  });

  writeGitHubOutputs(result);

  if (!result.ok) {
    for (const v of result.violations) {
      const loc = v.line ? `${v.file}:${v.line}` : v.file;
      process.stderr.write(`${v.rule}:${loc}:${v.message}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(
    `CONFIG_PROTECTION_OK checked=${result.checkedFilesCount}\n`,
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
    process.stderr.write(`CONFIG_PROTECTION_ERROR: ${msg}\n`);
    process.exit(1);
  }
}
