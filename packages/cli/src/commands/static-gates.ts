import fs from "node:fs";
import path from "node:path";
import {
  checkConfigProtection,
  scanUnicodeSafety,
  validateWorkflowSecurity,
} from "@ecc-github-agents/core";
import { assertNoToolsAllowed, loadCliEnvConfig } from "../config/env.js";
import { CliError } from "../errors.js";

const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".ecc-ledger",
  ".tmp",
  "tmp",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".wasm",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp3",
  ".mp4",
  ".avi",
  ".mov",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".a",
  ".o",
  ".pyc",
  ".class",
  ".jar",
  ".sqlite",
  ".db",
  ".pack",
  ".idx",
]);

const KNOWN_TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".yml",
  ".yaml",
  ".md",
  ".txt",
  ".sh",
  ".bash",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".cs",
  ".fs",
  ".cpp",
  ".cc",
  ".c",
  ".h",
  ".hpp",
  ".swift",
  ".php",
  ".rb",
  ".dart",
  ".vue",
  ".html",
  ".css",
  ".scss",
  ".xml",
  ".toml",
  ".ini",
  ".sql",
  ".env",
]);

const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const COMPOSITE_ACTION_RE = /^actions\/[^/]+\/action\.ya?ml$/i;

export interface StaticGateViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
}

export interface RunStaticGatesOptions {
  repoDir: string;
  env?: Record<string, string | undefined>;
  changedFiles?: readonly string[];
  diff?: string;
}

export interface RunStaticGatesResult {
  ok: boolean;
  repo: string;
  scannedFiles: number;
  scannedWorkflows: number;
  violationCount: number;
  violations: StaticGateViolation[];
}

function decodeTextBuffer(buf: Buffer, ext: string): string | null {
  if (BINARY_EXTENSIONS.has(ext)) {
    return null;
  }
  if (buf.includes(0) && !KNOWN_TEXT_EXTENSIONS.has(ext)) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

export function runStaticGates(
  options: RunStaticGatesOptions,
): RunStaticGatesResult {
  const cfg = loadCliEnvConfig(options.env);
  assertNoToolsAllowed(cfg.allowedTools, "static-gates");

  const repoRoot = path.resolve(options.repoDir);
  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(repoRoot);
  } catch {
    throw new CliError(
      "INVALID_REPO",
      `Repository directory does not exist: "${options.repoDir}"`,
      1,
    );
  }
  if (!rootStat.isDirectory()) {
    throw new CliError(
      "INVALID_REPO",
      `Repository path is not a directory: "${options.repoDir}"`,
      1,
    );
  }

  const violations: StaticGateViolation[] = [];
  let scannedFiles = 0;
  let scannedWorkflows = 0;

  const walk = (absDir: string, relPrefix: string): void => {
    const entries = fs.readdirSync(absDir).sort();
    for (const name of entries) {
      const absPath = path.join(absDir, name);
      const relPosix = relPrefix.length === 0 ? name : `${relPrefix}/${name}`;

      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(absPath);
      } catch {
        continue;
      }

      if (stat.isSymbolicLink()) {
        continue;
      }

      if (stat.isDirectory()) {
        if (IGNORED_DIRS.has(name)) {
          continue;
        }
        walk(absPath, relPosix);
        continue;
      }

      if (!stat.isFile()) {
        continue;
      }

      const isWorkflowOrAction =
        WORKFLOW_FILE_RE.test(relPosix) || COMPOSITE_ACTION_RE.test(relPosix);

      if (isWorkflowOrAction) {
        scannedWorkflows += 1;
        scannedFiles += 1;
        const yamlText = fs.readFileSync(absPath, "utf8");
        const wfResult = validateWorkflowSecurity(yamlText, relPosix);
        for (const v of wfResult.violations) {
          violations.push({
            rule: v.rule,
            file: v.file,
            line: v.line,
            message: v.message,
          });
        }
        continue;
      }

      if (stat.size > MAX_TEXT_FILE_BYTES) {
        continue;
      }

      const ext = path.posix.extname(name).toLowerCase();
      const buf = fs.readFileSync(absPath);
      const text = decodeTextBuffer(buf, ext);
      if (text === null) {
        continue;
      }

      scannedFiles += 1;
      const unicodeRes = scanUnicodeSafety(text, relPosix);
      for (const uv of unicodeRes.violations) {
        violations.push({
          rule: uv.rule,
          file: uv.file,
          line: uv.line,
          message: uv.message,
        });
      }
    }
  };

  walk(repoRoot, "");

  if (
    (options.changedFiles && options.changedFiles.length > 0) ||
    (options.diff && options.diff.length > 0)
  ) {
    const cpResult = checkConfigProtection(
      options.changedFiles ?? [],
      options.diff,
      { repoRoot },
    );
    for (const v of cpResult.violations) {
      violations.push({
        rule: v.rule,
        file: v.file,
        line: v.line ?? 1,
        message: v.message,
      });
    }
  }

  return {
    ok: violations.length === 0,
    repo: repoRoot,
    scannedFiles,
    scannedWorkflows,
    violationCount: violations.length,
    violations,
  };
}
