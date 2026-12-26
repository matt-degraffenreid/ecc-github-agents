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

async function assertNotSymlinkIfExists(targetPath: string): Promise<void> {
  try {
    const stat = await fs.promises.lstat(targetPath);
    if (stat.isSymbolicLink()) {
      throw new Error("Ledger path must not be a symbolic link");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw err;
  }
}

/**
 * Append-only JSONL ledger (`ecc.state-store.v1`) enforcing 0o600 permissions,
 * serialized in-process writes, and bounded size-based rotation (max 3 archives).
 */
export class JsonlLedgerStore implements LedgerStore {
  private readonly filePath: string;
  private readonly maxBytes: number;
  private readonly maxArchives: number;
  private writeQueue: Promise<void> = Promise.resolve();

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
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await assertNotSymlinkIfExists(this.filePath);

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
  }

  private async rotateArchives(): Promise<void> {
    const oldest = getLedgerArchivePath(this.filePath, this.maxArchives);
    try {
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
        await assertNotSymlinkIfExists(src);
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
      await fs.promises.rename(this.filePath, firstArchive);
      await fs.promises.chmod(firstArchive, 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }

  async readAll(): Promise<StateStoreLedgerRowV1[]> {
    await this.writeQueue;
    const files: string[] = [];
    for (let idx = this.maxArchives; idx >= 1; idx -= 1) {
      files.push(getLedgerArchivePath(this.filePath, idx));
    }
    files.push(this.filePath);

    const rows: StateStoreLedgerRowV1[] = [];
    for (const candidate of files) {
      let raw: string;
      try {
        await assertNotSymlinkIfExists(candidate);
        raw = await fs.promises.readFile(candidate, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          continue;
        }
        throw err;
      }

      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.length === 0) {
          continue;
        }
        try {
          const parsedJson: unknown = JSON.parse(trimmed);
          const parsed = StateStoreLedgerRowSchema.safeParse(parsedJson);
          if (parsed.success) {
            rows.push(parsed.data);
          }
        } catch {
          // Ignore malformed/partial lines defensively.
        }
      }
    }

    return rows;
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
    const rows = await this.readAll();
    return rows.length;
  }

  async checkWritable(): Promise<LedgerWritableResult> {
    const dir = path.dirname(this.filePath);
    try {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.promises.access(dir, fs.constants.W_OK);
      await assertNotSymlinkIfExists(this.filePath);
      try {
        await fs.promises.access(this.filePath, fs.constants.W_OK);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          return { ok: false, reason: "ledger_file_unwritable" };
        }
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: "ledger_dir_unwritable" };
    }
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }
}
