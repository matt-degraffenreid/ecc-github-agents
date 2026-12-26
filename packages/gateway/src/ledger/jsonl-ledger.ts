import fs from "node:fs";
import path from "node:path";
import {
  StateStoreLedgerRowSchema,
  type StateStoreLedgerRowV1,
} from "@ecc-github-agents/core";

export interface LedgerSummary {
  readonly totalCostUsd: number;
  readonly runCount: number;
  readonly dailyCostUsd: number;
}

export type LedgerWritableResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface LedgerStore {
  append(row: StateStoreLedgerRowV1): Promise<void>;
  readAll(): Promise<StateStoreLedgerRowV1[]>;
  summarizeForRepository(
    repository: string,
    now?: Date,
    runId?: string,
  ): Promise<LedgerSummary>;
  countRecords(): Promise<number>;
  checkWritable(): Promise<LedgerWritableResult>;
  flush(): Promise<void>;
}

export interface JsonlLedgerStoreOptions {
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly maxArchives?: number;
}

function roundUsd(value: number): number {
  return Math.round(Math.max(0, value) * 1_000_000) / 1_000_000;
}

export function getLedgerArchivePath(basePath: string, index: number): string {
  if (basePath.endsWith(".jsonl")) {
    return `${basePath.slice(0, -".jsonl".length)}.${index}.jsonl`;
  }
  return `${basePath}.${index}.jsonl`;
}

async function assertNoSymlinkInPath(targetPath: string): Promise<void> {
  const resolved = path.resolve(targetPath);
  const { root } = path.parse(resolved);
  const segments = resolved
    .slice(root.length)
    .split(path.sep)
    .filter((s) => s.length > 0);

  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    try {
      const stat = await fs.promises.lstat(current);
      if (stat.isSymbolicLink()) {
        const err = new Error(
          `SYMLINK_FORBIDDEN: Ledger path component "${current}" must not be a symbolic link`,
        ) as NodeJS.ErrnoException;
        err.code = "SYMLINK_FORBIDDEN";
        throw err;
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return;
      }
      if (code === "ELOOP") {
        const loopErr = new Error(
          `SYMLINK_FORBIDDEN: Symbolic link loop detected at "${current}"`,
        ) as NodeJS.ErrnoException;
        loopErr.code = "SYMLINK_FORBIDDEN";
        throw loopErr;
      }
      throw err;
    }
  }
}

/**
 * Append-only JSONL ledger (`ecc.state-store.v1`) enforcing 0o600 permissions,
 * serialized in-process writes, ancestor symlink defense, O(1) cached record
 * counts, and bounded size-based rotation (max 3 archives).
 */
export class JsonlLedgerStore implements LedgerStore {
  private readonly filePath: string;
  private readonly maxBytes: number;
  private readonly maxArchives: number;
  private writeQueue: Promise<void> = Promise.resolve();
  private initializedCount = false;
  private activeCount = 0;
  private archiveCounts: number[] = [];

  constructor(options: JsonlLedgerStoreOptions) {
    this.filePath = path.resolve(options.filePath);
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? 52_428_800));
    this.maxArchives = Math.max(1, Math.floor(options.maxArchives ?? 3));
  }

  getPath(): string {
    return this.filePath;
  }

  async append(row: StateStoreLedgerRowV1): Promise<void> {
    const validated = StateStoreLedgerRowSchema.parse(row);
    const line = `${JSON.stringify(validated)}\n`;

    const op = this.writeQueue.then(() => this.appendSerialized(line));
    // Keep queue alive even if a single write fails.
    this.writeQueue = op.catch(() => undefined);
    return op;
  }

  private async appendSerialized(line: string): Promise<void> {
    await assertNoSymlinkInPath(this.filePath);
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await assertNoSymlinkInPath(this.filePath);

    const lineBytes = Buffer.byteLength(line, "utf8");
    let currentSize = 0;
    try {
      const stat = await fs.promises.stat(this.filePath);
      currentSize = stat.size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }

    if (currentSize > 0 && currentSize + lineBytes > this.maxBytes) {
      await this.rotateArchives();
    }

    const handle = await fs.promises.open(this.filePath, "a", 0o600);
    try {
      await handle.writeFile(line, "utf8");
      await handle.datasync();
    } finally {
      await handle.close();
    }
    await fs.promises.chmod(this.filePath, 0o600);
    if (this.initializedCount) {
      this.activeCount += 1;
    }
  }

  private async rotateArchives(): Promise<void> {
    const oldest = getLedgerArchivePath(this.filePath, this.maxArchives);
    try {
      await assertNoSymlinkInPath(oldest);
      await fs.promises.unlink(oldest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }

    for (let idx = this.maxArchives - 1; idx >= 1; idx -= 1) {
      const src = getLedgerArchivePath(this.filePath, idx);
      const dest = getLedgerArchivePath(this.filePath, idx + 1);
      try {
        await assertNoSymlinkInPath(src);
        await assertNoSymlinkInPath(dest);
        await fs.promises.rename(src, dest);
        await fs.promises.chmod(dest, 0o600);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw err;
        }
      }
    }

    const firstArchive = getLedgerArchivePath(this.filePath, 1);
    try {
      await assertNoSymlinkInPath(this.filePath);
      await assertNoSymlinkInPath(firstArchive);
      await fs.promises.rename(this.filePath, firstArchive);
      await fs.promises.chmod(firstArchive, 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }

    if (this.initializedCount) {
      this.archiveCounts.unshift(this.activeCount);
      if (this.archiveCounts.length > this.maxArchives) {
        this.archiveCounts.length = this.maxArchives;
      }
      this.activeCount = 0;
    }
  }

  async readAll(): Promise<StateStoreLedgerRowV1[]> {
    await this.writeQueue;
    await assertNoSymlinkInPath(this.filePath);

    const rows: StateStoreLedgerRowV1[] = [];
    const nextArchiveCounts: number[] = [];

    for (let idx = this.maxArchives; idx >= 1; idx -= 1) {
      const candidate = getLedgerArchivePath(this.filePath, idx);
      const count = await this.readFileRows(candidate, rows);
      nextArchiveCounts[idx - 1] = count;
    }

    const nextActiveCount = await this.readFileRows(this.filePath, rows);
    this.activeCount = nextActiveCount;
    this.archiveCounts = nextArchiveCounts.filter((c) => c > 0);
    this.initializedCount = true;

    return rows;
  }

  private async readFileRows(
    candidate: string,
    out: StateStoreLedgerRowV1[],
  ): Promise<number> {
    let raw: string;
    try {
      await assertNoSymlinkInPath(candidate);
      raw = await fs.promises.readFile(candidate, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return 0;
      }
      throw err;
    }

    let count = 0;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      try {
        const parsedJson: unknown = JSON.parse(trimmed);
        const parsed = StateStoreLedgerRowSchema.safeParse(parsedJson);
        if (parsed.success) {
          out.push(parsed.data);
          count += 1;
        }
      } catch {
        // Ignore malformed/partial lines defensively.
      }
    }
    return count;
  }

  async summarizeForRepository(
    repository: string,
    now: Date = new Date(),
    runId?: string,
  ): Promise<LedgerSummary> {
    const rows = await this.readAll();
    const today = now.toISOString().slice(0, 10);

    let totalCostUsd = 0;
    let dailyCostUsd = 0;
    const runIds = new Set<string>();

    for (const row of rows) {
      if (row.repository !== repository) {
        continue;
      }
      if (runId !== undefined && row.runId !== runId) {
        continue;
      }
      runIds.add(row.runId);
      totalCostUsd += row.costUsd;
      if (row.timestamp.slice(0, 10) === today) {
        dailyCostUsd += row.costUsd;
      }
    }

    return {
      totalCostUsd: roundUsd(totalCostUsd),
      runCount: runIds.size,
      dailyCostUsd: roundUsd(dailyCostUsd),
    };
  }

  async countRecords(): Promise<number> {
    await this.writeQueue;
    if (!this.initializedCount) {
      await this.readAll();
    }
    return (
      this.activeCount +
      this.archiveCounts.reduce((sum, count) => sum + count, 0)
    );
  }

  async checkWritable(): Promise<LedgerWritableResult> {
    const dir = path.dirname(this.filePath);
    try {
      await assertNoSymlinkInPath(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "SYMLINK_FORBIDDEN") {
        return { ok: false, reason: "ledger_symlink_forbidden" };
      }
      return { ok: false, reason: "ledger_dir_unwritable" };
    }

    try {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      await assertNoSymlinkInPath(this.filePath);
      await fs.promises.access(dir, fs.constants.W_OK);
      try {
        await fs.promises.access(this.filePath, fs.constants.W_OK);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          return { ok: false, reason: "ledger_file_unwritable" };
        }
      }
      return { ok: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "SYMLINK_FORBIDDEN") {
        return { ok: false, reason: "ledger_symlink_forbidden" };
      }
      return { ok: false, reason: "ledger_dir_unwritable" };
    }
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }
}
