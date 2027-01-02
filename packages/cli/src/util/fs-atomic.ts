import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  checkConfigProtection,
  PathGuardError,
  redactSecrets,
} from "@ecc-github-agents/core";
import { z } from "zod";
import { CliError } from "../errors.js";

export const SAFE_REL_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9_./-]*$/;
const SAFE_DOT_REL_PATH_RE = /^\.[A-Za-z0-9][A-Za-z0-9_./-]*$/;

export const TEST_FILE_PATH_RE =
  /(^|\/)(test|tests|__tests__)\/|(\.test\.|\.spec\.|_test\.)/;

const SCRUBBED_CHILD_ENV_KEYS: ReadonlySet<string> = new Set([
  "LLM_GATEWAY_OIDC_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_URL",
  "ECC_DEV_LOOPBACK_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "NPM_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_COMPATIBLE_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "VERTEX_ACCESS_TOKEN",
  "ECC_APP_PRIVATE_KEY",
  "NODE_TEST_CONTEXT",
]);

const SCRUBBED_CHILD_ENV_RE =
  /^ECC_.*TOKEN|_(?:SECRET|API_KEY|PRIVATE_KEY)(?:_|$)|_TOKEN$/i;

/**
 * Walks every existing path component from filesystem root down to `targetPath`
 * and fails closed (`SYMLINK_FORBIDDEN`) if any ancestor or target segment is
 * a symbolic link.
 */
export function assertNoSymlinkInPath(targetPath: string): void {
  if (typeof targetPath !== "string" || targetPath.length === 0 || targetPath.includes("\0")) {
    throw new CliError("INVALID_PATH", "Target path is empty or contains null bytes", 1);
  }

  const abs = path.resolve(targetPath);
  const root = path.parse(abs).root;
  const rel = abs.slice(root.length);
  const segments = rel.split(path.sep).filter((s) => s.length > 0);

  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    if (
      process.platform === "darwin" &&
      (current === "/var" || current === "/tmp")
    ) {
      continue;
    }
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new CliError(
          "SYMLINK_FORBIDDEN",
          `Refusing to traverse symbolic link "${current}"`,
          1,
        );
      }
    } catch (err) {
      if (err instanceof CliError) {
        throw err;
      }
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        break;
      }
      if (code === "ELOOP") {
        throw new CliError(
          "SYMLINK_FORBIDDEN",
          `Symbolic link loop detected at "${current}"`,
          1,
        );
      }
      throw err;
    }
  }
}

export function assertNotSymlink(filePath: string): void {
  assertNoSymlinkInPath(filePath);
}

/**
 * Atomically writes `content` to `targetPath` via sibling temp file + rename,
 * enforcing `mode` (default `0o600`) and rejecting symlinks on every ancestor
 * and target segment BEFORE creating parent directories or writing bytes.
 */
export function writeFileAtomic(
  targetPath: string,
  content: string,
  mode = 0o600,
): void {
  const absTarget = path.resolve(targetPath);
  assertNoSymlinkInPath(absTarget);

  const dir = path.dirname(absTarget);
  fs.mkdirSync(dir, { recursive: true });
  assertNoSymlinkInPath(dir);

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(dir, `.ecc-tmp-${suffix}`);

  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
    fs.chmodSync(tmpPath, mode);
    fs.renameSync(tmpPath, absTarget);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

export function writeJsonAtomic(
  targetPath: string,
  value: unknown,
  mode = 0o600,
): void {
  writeFileAtomic(targetPath, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export function readJsonFile(filePath: string, label: string): unknown {
  assertNoSymlinkInPath(filePath);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "read failed";
    throw new CliError("FILE_READ_ERROR", `Failed to read ${label}: ${msg}`, 1);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "invalid JSON";
    throw new CliError(
      "INVALID_JSON",
      `Failed to parse JSON in ${label}: ${msg}`,
      1,
    );
  }
}

/**
 * Extracts a JSON payload from raw model text (plain JSON or fenced ```json``` block).
 */
export function extractModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliError("INVALID_MODEL_OUTPUT", "Model returned empty content", 1);
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Try fenced code block extraction
  }

  const fencePatterns = [
    /```json\s*\r?\n([\s\S]*)\r?\n```/i,
    /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i,
  ];
  for (const pattern of fencePatterns) {
    const match = pattern.exec(trimmed);
    if (match && match[1]) {
      try {
        return JSON.parse(match[1].trim()) as unknown;
      } catch {
        // Try next strategy
      }
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
    } catch {
      // Fall through to structured error
    }
  }

  throw new CliError(
    "INVALID_MODEL_OUTPUT",
    "Model output did not contain valid JSON",
    1,
  );
}

/**
 * Safely loads up to `maxFiles` existing non-symlink repo files referenced in `specText`
 * so RED/GREEN phases see exact target source contents without hallucinating full files.
 */
export function loadReferencedRepoFiles(
  repoDir: string,
  specText: string,
  maxFiles = 6,
  maxFileBytes = 64 * 1024,
): string {
  const root = path.resolve(repoDir);
  const pathRe = /\b(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}\b/g;
  const seen = new Set<string>();
  const snippets: string[] = [];

  for (const match of specText.matchAll(pathRe)) {
    if (snippets.length >= maxFiles) {
      break;
    }
    const rel = match[0];
    if (seen.has(rel) || !SAFE_REL_PATH_RE.test(rel)) {
      continue;
    }
    seen.add(rel);
    try {
      const abs = assertPathWithinRoot(root, rel);
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxFileBytes) {
        continue;
      }
      const raw = fs.readFileSync(abs, "utf8");
      snippets.push(`### ${rel}\n${redactSecrets(raw).redacted}`);
    } catch {
      // Ignore non-existent or out-of-root paths mentioned in prose
    }
  }

  return snippets.join("\n\n");
}

export const ProposedFileEditSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});
export type ProposedFileEdit = z.infer<typeof ProposedFileEditSchema>;

export const ProposedEditBatchSchema = z.object({
  files: z.array(ProposedFileEditSchema).min(1),
  planTasks: z
    .array(
      z.object({
        task: z.string().min(1),
        testFile: z.string().min(1),
      }),
    )
    .optional(),
});
export type ProposedEditBatch = z.infer<typeof ProposedEditBatchSchema>;

export interface ValidateAndApplyOptions {
  repoDir: string;
  edits: readonly ProposedFileEdit[];
  requireTestPathsOnly?: boolean;
  fileMode?: number;
}

export function normalizeRelPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

export function assertSafeSafeTestRelPath(
  relPath: string,
  code = "INVALID_PATH",
): string {
  const norm = normalizeRelPosix(relPath);
  if (
    !SAFE_REL_PATH_RE.test(norm) ||
    norm.split("/").some((seg) => seg === ".." || seg === ".")
  ) {
    throw new CliError(
      code,
      `Path "${relPath}" must match ${SAFE_REL_PATH_RE.source} without option prefixes or traversal segments`,
      1,
    );
  }
  return norm;
}

/**
 * Validates EVERY proposed edit path and content through `assertPathWithinRoot`,
 * optional test-path restriction, `checkConfigProtection` (including full-file
 * anti-skip test guard and symlink rejection), and CLI option-prefix rejection
 * BEFORE writing a single byte to disk.
 */
export function validateAndApplyRepoEdits(
  options: ValidateAndApplyOptions,
): string[] {
  const { repoDir, edits, requireTestPathsOnly = false, fileMode = 0o644 } = options;

  if (edits.length === 0) {
    throw new CliError("EMPTY_EDIT_BATCH", "No file edits proposed", 1);
  }

  const resolvedEdits: Array<{ relPath: string; absPath: string; content: string }> =
    [];
  const contentMap = new Map<string, string>();
  const relPaths: string[] = [];

  for (const edit of edits) {
    let absPath: string;
    try {
      absPath = assertPathWithinRoot(repoDir, edit.path);
    } catch (err) {
      if (err instanceof PathGuardError) {
        throw new CliError(err.code, err.message, 1);
      }
      throw err;
    }

    const canonicalRoot = fs.realpathSync(path.resolve(repoDir));
    const relFromRoot = normalizeRelPosix(path.relative(canonicalRoot, absPath));
    if (relFromRoot.length === 0) {
      throw new CliError(
        "INVALID_PATH",
        "Refusing to overwrite repository root directory",
        1,
      );
    }

    if (relFromRoot.startsWith("-")) {
      throw new CliError(
        "INVALID_PATH",
        `Refusing edit path starting with leading "-" (CLI flag injection risk): "${relFromRoot}"`,
        1,
      );
    }

    if (requireTestPathsOnly) {
      assertSafeSafeTestRelPath(relFromRoot, "INVALID_PATH");
      if (!TEST_FILE_PATH_RE.test(relFromRoot)) {
        throw new CliError(
          "RED_NON_TEST_WRITE",
          `tdd-red forbids writing non-test file "${relFromRoot}"`,
          1,
        );
      }
    }

    resolvedEdits.push({
      relPath: relFromRoot,
      absPath,
      content: edit.content,
    });
    relPaths.push(relFromRoot);
    contentMap.set(relFromRoot, edit.content);
  }

  const guardResult = checkConfigProtection(relPaths, contentMap, {
    repoRoot: repoDir,
  });
  if (!guardResult.ok) {
    const first = guardResult.violations[0];
    const summary = guardResult.violations
      .map((v) => `${v.rule}:${v.file}`)
      .join(", ");
    throw new CliError(
      first?.rule ?? "CONFIG_PROTECTION_VIOLATION",
      `Edit batch rejected by config protection guard: ${summary}`,
      1,
    );
  }

  for (const item of resolvedEdits) {
    const valid =
      SAFE_REL_PATH_RE.test(item.relPath) ||
      SAFE_DOT_REL_PATH_RE.test(item.relPath);
    if (!valid || item.relPath.split("/").some((seg) => seg === "..")) {
      throw new CliError(
        "INVALID_PATH",
        `Edit path "${item.relPath}" contains disallowed characters`,
        1,
      );
    }
  }

  for (const item of resolvedEdits) {
    writeFileAtomic(item.absPath, item.content, fileMode);
  }

  return resolvedEdits.map((e) => e.relPath);
}

/**
 * Splits a simple command string into argv tokens without invoking a shell.
 */
export function splitCommandArgs(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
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

    if (/[;&|`$<>()]/.test(ch)) {
      throw new CliError(
        "UNSAFE_COMMAND",
        `Test command contains forbidden shell metacharacter "${ch}"`,
        1,
      );
    }

    current += ch;
  }

  if (quote !== null) {
    throw new CliError("UNSAFE_COMMAND", "Unterminated quote in test command", 1);
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    throw new CliError("UNSAFE_COMMAND", "Test command cannot be empty", 1);
  }
  return tokens;
}

/**
 * Returns a copy of `sourceEnv` stripped of OIDC tokens, GitHub/npm/cloud
 * credentials, secret/key env vars, and `NODE_TEST_CONTEXT` before spawning
 * untrusted repository test code.
 */
export function scrubChildTestEnv(
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const scrubbed: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (SCRUBBED_CHILD_ENV_KEYS.has(key) || SCRUBBED_CHILD_ENV_RE.test(key)) {
      continue;
    }
    scrubbed[key] = value;
  }
  return scrubbed;
}

/**
 * Executes a test command via argv array (`shell: false`) with scrubbed child
 * env, strict `SAFE_REL_PATH_RE` path validation (blocking `--eval=`/`--import=`
 * flag injection), and fail-closed signal termination handling.
 */
export function runTestCommand(
  repoDir: string,
  testCommand: string,
  testFiles: readonly string[],
  errorCode: string,
): number {
  const argv = splitCommandArgs(testCommand);
  const safeFiles = testFiles.map((tf) =>
    assertSafeSafeTestRelPath(tf, "INVALID_PATH"),
  );
  const childEnv = scrubChildTestEnv(process.env);

  const execResult = spawnSync(argv[0]!, [...argv.slice(1), ...safeFiles], {
    cwd: repoDir,
    env: childEnv,
    shell: false,
    encoding: "utf8",
    timeout: 60_000,
  });

  if (execResult.error) {
    throw new CliError(
      errorCode,
      `Failed to execute test command: ${execResult.error.message}`,
      1,
    );
  }
  if (execResult.signal !== null) {
    throw new CliError(
      errorCode,
      `Test command terminated by signal ${execResult.signal}`,
      1,
    );
  }
  if (execResult.status === null) {
    throw new CliError(
      errorCode,
      "Test command exited without a numeric exit code",
      1,
    );
  }
  return execResult.status;
}
