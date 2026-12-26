import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  checkConfigProtection,
  PathGuardError,
} from "@ecc-github-agents/core";
import { z } from "zod";
import { CliError } from "../errors.js";

export function assertNotSymlink(filePath: string): void {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      throw new CliError(
        "SYMLINK_FORBIDDEN",
        `Refusing to access symbolic link "${filePath}"`,
        1,
      );
    }
  } catch (err) {
    if (err instanceof CliError) {
      throw err;
    }
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
  }
}

/**
 * Atomically writes `content` to `targetPath` via sibling temp file + rename,
 * enforcing `mode` (default `0o600`) and refusing to overwrite symlinks.
 */
export function writeFileAtomic(
  targetPath: string,
  content: string,
  mode = 0o600,
): void {
  const absTarget = path.resolve(targetPath);
  assertNotSymlink(absTarget);

  const dir = path.dirname(absTarget);
  fs.mkdirSync(dir, { recursive: true });
  assertNotSymlink(dir);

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
  assertNotSymlink(filePath);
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

  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as unknown;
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

export const TEST_FILE_PATH_RE =
  /(^|\/)(test|tests|__tests__)\/|(\.test\.|\.spec\.|_test\.)/;

function normalizeRelPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

/**
 * Validates EVERY proposed edit path and content through `assertPathWithinRoot`,
 * optional test-path restriction, and `checkConfigProtection` (including anti-skip
 * test guard and symlink rejection) BEFORE writing a single byte to disk.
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

    if (requireTestPathsOnly && !TEST_FILE_PATH_RE.test(relFromRoot)) {
      throw new CliError(
        "RED_NON_TEST_WRITE",
        `tdd-red forbids writing non-test file "${relFromRoot}"`,
        1,
      );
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

  // All checks passed: write files atomically inside repoDir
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
 * Executes a test command via argv array (`shell: false`) with `NODE_TEST_CONTEXT`
 * stripped so nested `node --test` invocations execute independently.
 */
export function runTestCommand(
  repoDir: string,
  testCommand: string,
  testFiles: readonly string[],
  errorCode: string,
): number {
  const argv = splitCommandArgs(testCommand);
  const childEnv: Record<string, string | undefined> = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;

  const execResult = spawnSync(argv[0]!, [...argv.slice(1), ...testFiles], {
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
  return execResult.status ?? 1;
}
