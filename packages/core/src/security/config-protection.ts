import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  MAX_PATH_LENGTH,
  PathGuardError,
} from "./path-guard.js";

export type ConfigViolationRule =
  | "INVALID_PATH"
  | "PATH_OUTSIDE_ROOT"
  | "SYMLINK_FORBIDDEN"
  | "PROTECTED_REPO_PATH"
  | "PROTECTED_CONFIG_FILE"
  | "SKIPPED_TEST_FORBIDDEN";

export interface ConfigViolation {
  rule: ConfigViolationRule;
  file: string;
  line?: number;
  message: string;
}

export interface ConfigProtectionResult {
  ok: boolean;
  violations: ConfigViolation[];
}

export interface ConfigProtectionOptions {
  repoRoot?: string;
}

export const PROTECTED_ROOT_PATHS: readonly string[] = Object.freeze([
  ".git/",
  ".github/workflows/",
  ".github/CODEOWNERS",
  ".agentshield/",
  "hooks/",
]);

export const PROTECTED_CONFIG_BASENAMES: readonly string[] = Object.freeze([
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
  PROTECTED_CONFIG_BASENAMES.map((b) => b.toLowerCase()),
);

export const PROTECTED_CONFIG_PATTERNS: readonly RegExp[] = Object.freeze([
  /^(eslint|prettier|stylelint|commitlint|oxlint)\.config(\.[A-Za-z0-9_-]+)*\.(js|mjs|cjs|ts|mts|cts)$/i,
  /^\.(eslintrc|prettierrc|stylelintrc|markdownlintrc)(\.[A-Za-z0-9_-]+)*\.(js|cjs|mjs|json|jsonc|yml|yaml|toml)$/i,
]);

export const SKIPPED_TEST_PATTERNS: readonly RegExp[] = Object.freeze([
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

function normalizeRelPosix(filePath: string): string {
  const slashed = filePath.replace(/\\/g, "/");
  const normalized = path.posix.normalize(slashed);
  if (normalized === ".") {
    return "";
  }
  const strippedLeading = normalized.startsWith("./")
    ? normalized.slice(2)
    : normalized;
  return strippedLeading.length > 1 && strippedLeading.endsWith("/")
    ? strippedLeading.slice(0, -1)
    : strippedLeading;
}

export function isProtectedRepoPath(relPath: string): boolean {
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

export function isProtectedConfigBasename(filePathOrBasename: string): boolean {
  const norm = normalizeRelPosix(filePathOrBasename);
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

function isUnifiedDiff(content: string): boolean {
  return (
    /^diff --git /m.test(content) ||
    (/^--- /m.test(content) && /^\+\+\+ /m.test(content) && /^@@ /m.test(content))
  );
}

export type SkippedTestScanMode = "auto" | "full" | "diff";

export interface ScanSkippedTestsOptions {
  filePath?: string;
  mode?: SkippedTestScanMode;
}

export function scanSkippedTests(
  content: string,
  filePathOrOptions?: string | ScanSkippedTestsOptions,
  maybeOptions?: ScanSkippedTestsOptions,
): ConfigViolation[] {
  const filePath =
    typeof filePathOrOptions === "string"
      ? filePathOrOptions
      : (filePathOrOptions?.filePath ?? maybeOptions?.filePath ?? "<diff>");
  const mode: SkippedTestScanMode =
    typeof filePathOrOptions === "object" && filePathOrOptions !== null
      ? (filePathOrOptions.mode ?? "auto")
      : (maybeOptions?.mode ?? "auto");

  const violations: ConfigViolation[] = [];
  const diffMode =
    mode === "diff" ? true : mode === "full" ? false : isUnifiedDiff(content);
  const lines = content.split(/\r?\n/);
  let currentFile = filePath;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    let lineToCheck = rawLine;

    if (diffMode) {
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
      lineToCheck = rawLine.slice(1);
    }

    for (const pattern of SKIPPED_TEST_PATTERNS) {
      if (pattern.test(lineToCheck)) {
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

function hasTraversalWithoutRoot(filePath: string): boolean {
  if (path.isAbsolute(filePath) || /^[A-Za-z]:[\\/]/.test(filePath)) {
    return true;
  }
  const normalized = path.posix.normalize(filePath.replace(/\\/g, "/"));
  return normalized === ".." || normalized.startsWith("../");
}

/**
 * Evaluates file paths and optional diff/content against the 6-step security precedence:
 * 1. Null-byte and path length bounds
 * 2. Boundary containment (`assertPathWithinRoot` or relative traversal ban)
 * 3. `lstatSync` symlink rejection
 * 4. Root-anchored protected directory/file paths
 * 5. Protected ECC config basenames/patterns at any nesting depth
 * 6. Anti-skip-test scan across diffs or file contents
 */
export function checkConfigProtection(
  files: readonly string[],
  diffOrFileContents?:
    | string
    | ReadonlyMap<string, string>
    | Record<string, string>,
  options?: ConfigProtectionOptions,
): ConfigProtectionResult {
  const violations: ConfigViolation[] = [];
  const repoRoot = options?.repoRoot;

  for (const rawFile of files) {
    // 1. Null-byte & length bounds
    if (
      typeof rawFile !== "string" ||
      rawFile.length === 0 ||
      rawFile.includes("\0") ||
      rawFile.length > MAX_PATH_LENGTH
    ) {
      violations.push({
        rule: "INVALID_PATH",
        file: String(rawFile),
        message: "Path is empty, contains a null byte, or exceeds length bounds",
      });
      continue;
    }

    // 2 & 3. Boundary containment + symlink ban
    let relPath = rawFile;
    if (repoRoot !== undefined) {
      try {
        const resolved = assertPathWithinRoot(repoRoot, rawFile);
        const canonicalRoot = (() => {
          try {
            return fs.realpathSync(path.resolve(repoRoot));
          } catch {
            return path.resolve(repoRoot);
          }
        })();
        relPath = path.relative(canonicalRoot, resolved);
      } catch (err) {
        if (err instanceof PathGuardError) {
          violations.push({
            rule: err.code,
            file: rawFile,
            message: err.message,
          });
          continue;
        }
        throw err;
      }
    } else {
      if (hasTraversalWithoutRoot(rawFile)) {
        violations.push({
          rule: "PATH_OUTSIDE_ROOT",
          file: rawFile,
          message: `Path "${rawFile}" escapes repository root`,
        });
        continue;
      }
      // Check symlink if path exists locally on disk
      try {
        if (fs.lstatSync(rawFile).isSymbolicLink()) {
          violations.push({
            rule: "SYMLINK_FORBIDDEN",
            file: rawFile,
            message: `Symbolic link is forbidden at "${rawFile}"`,
          });
          continue;
        }
      } catch {
        // Non-existent relative path without repoRoot is allowed to proceed to static checks
      }
    }

    // 4. Root-anchored protected paths
    if (isProtectedRepoPath(relPath)) {
      violations.push({
        rule: "PROTECTED_REPO_PATH",
        file: rawFile,
        message: `Modification of protected repository path "${normalizeRelPosix(relPath)}" is forbidden`,
      });
      continue;
    }

    // 5. Protected ECC config basenames / patterns at any depth
    if (isProtectedConfigBasename(relPath)) {
      violations.push({
        rule: "PROTECTED_CONFIG_FILE",
        file: rawFile,
        message: `Modification of protected config file "${path.posix.basename(normalizeRelPosix(relPath))}" is forbidden`,
      });
    }
  }

  // 6. Skipped-test scan
  if (typeof diffOrFileContents === "string" && diffOrFileContents.length > 0) {
    violations.push(...scanSkippedTests(diffOrFileContents));
  } else if (diffOrFileContents instanceof Map) {
    for (const [fp, content] of diffOrFileContents.entries()) {
      violations.push(...scanSkippedTests(content, fp, { mode: "full" }));
    }
  } else if (
    diffOrFileContents !== undefined &&
    typeof diffOrFileContents === "object"
  ) {
    for (const [fp, content] of Object.entries(diffOrFileContents)) {
      violations.push(...scanSkippedTests(content, fp, { mode: "full" }));
    }
  }

  return { ok: violations.length === 0, violations };
}
