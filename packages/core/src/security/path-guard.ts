import fs from "node:fs";
import path from "node:path";

export type PathGuardErrorCode =
  | "INVALID_PATH"
  | "PATH_OUTSIDE_ROOT"
  | "SYMLINK_FORBIDDEN";

export const MAX_PATH_LENGTH = 4096;

export class PathGuardError extends Error {
  readonly code: PathGuardErrorCode;

  constructor(code: PathGuardErrorCode, message: string) {
    super(message);
    this.name = "PathGuardError";
    this.code = code;
  }
}

function validateRawPath(value: string, label: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new PathGuardError("INVALID_PATH", `${label} must be a non-empty path`);
  }
  if (value.includes("\0")) {
    throw new PathGuardError(
      "INVALID_PATH",
      `${label} contains forbidden null byte`,
    );
  }
  if (value.length > MAX_PATH_LENGTH) {
    throw new PathGuardError(
      "INVALID_PATH",
      `${label} exceeds maximum length of ${MAX_PATH_LENGTH} characters`,
    );
  }
}

function tryRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Resolves `targetPath` relative to `rootDir`, enforces strict directory containment
 * using a trailing path separator (blocking prefix collisions such as `/root-evil`),
 * and rejects any symlink component along the path inside `rootDir`.
 */
export function assertPathWithinRoot(
  rootDir: string,
  targetPath: string,
): string {
  validateRawPath(rootDir, "rootDir");
  validateRawPath(targetPath, "targetPath");

  // Reject Windows-style parent traversal even on POSIX hosts.
  if (/(?:^|\\)\.\.(?:\\|$)/.test(targetPath)) {
    throw new PathGuardError(
      "PATH_OUTSIDE_ROOT",
      `Path "${targetPath}" contains forbidden backslash traversal`,
    );
  }

  const absRoot = path.resolve(rootDir);
  const canonicalRoot = tryRealpath(absRoot);

  let resolved: string;
  if (path.isAbsolute(targetPath)) {
    const absTarget = path.resolve(targetPath);
    const absRootPrefix = absRoot.endsWith(path.sep)
      ? absRoot
      : `${absRoot}${path.sep}`;
    if (
      canonicalRoot !== absRoot &&
      (absTarget === absRoot || absTarget.startsWith(absRootPrefix))
    ) {
      const relFromAbs = path.relative(absRoot, absTarget);
      resolved = relFromAbs.length === 0
        ? canonicalRoot
        : path.resolve(canonicalRoot, relFromAbs);
    } else {
      resolved = absTarget;
    }
  } else {
    resolved = path.resolve(canonicalRoot, targetPath);
  }

  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;

  if (resolved !== canonicalRoot && !resolved.startsWith(rootPrefix)) {
    throw new PathGuardError(
      "PATH_OUTSIDE_ROOT",
      `Resolved path "${resolved}" escapes root "${canonicalRoot}"`,
    );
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
          throw new PathGuardError(
            "SYMLINK_FORBIDDEN",
            `Symbolic link is forbidden at "${current}"`,
          );
        }
      } catch (err) {
        if (err instanceof PathGuardError) {
          throw err;
        }
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          break;
        }
        // Fail closed on unexpected filesystem errors (e.g., ELOOP, EACCES, EIO).
        if (code === "ELOOP") {
          throw new PathGuardError(
            "SYMLINK_FORBIDDEN",
            `Symbolic link loop detected at "${current}"`,
          );
        }
        throw new PathGuardError(
          "INVALID_PATH",
          `Unable to inspect path segment "${current}": ${code ?? "UNKNOWN_ERROR"}`,
        );
      }
    }
  }

  return resolved;
}
