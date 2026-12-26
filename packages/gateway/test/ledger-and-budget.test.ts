import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { StateStoreLedgerRowV1 } from "@ecc-github-agents/core";
import {
  BudgetEnforcer,
  getLedgerArchivePath,
  JsonlLedgerStore,
  SlidingWindowRateLimiter,
} from "../dist/index.js";

function makeRow(
  overrides: Partial<StateStoreLedgerRowV1> = {},
): StateStoreLedgerRowV1 {
  return {
    schemaVersion: "ecc.state-store.v1",
    recordType: "llm_completion",
    timestamp: new Date().toISOString(),
    requestId: `req_${Math.random().toString(16).slice(2, 10)}`,
    runId: "run-1",
    repository: "example-org/repo-a",
    agent: "code-reviewer",
    tier: "standard",
    provider: "mock",
    model: "mock-standard-v1",
    inputTokens: 1000,
    cachedInputTokens: 200,
    outputTokens: 250,
    costUsd: 0.05,
    redactionCount: 0,
    status: "ok",
    ...overrides,
  };
}

describe("JsonlLedgerStore permissions, rotation, symlink defense, and scoping", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-gw-ledger-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes 0o600 JSONL rows, serializes concurrent appends, and scopes summary by repository", async () => {
    const ledgerFile = path.join(tmpDir, "basic", "usage.jsonl");
    const store = new JsonlLedgerStore({ filePath: ledgerFile });

    const writable = await store.checkWritable();
    assert.deepEqual(writable, { ok: true });

    const today = new Date("2026-12-26T12:00:00.000Z");
    const yesterday = new Date("2026-12-25T12:00:00.000Z");

    await Promise.all([
      store.append(
        makeRow({
          repository: "example-org/repo-a",
          runId: "run-1",
          costUsd: 0.25,
          timestamp: today.toISOString(),
        }),
      ),
      store.append(
        makeRow({
          repository: "example-org/repo-a",
          runId: "run-2",
          costUsd: 0.5,
          timestamp: yesterday.toISOString(),
        }),
      ),
      store.append(
        makeRow({
          repository: "example-org/repo-b",
          runId: "run-9",
          costUsd: 9.99,
          timestamp: today.toISOString(),
        }),
      ),
    ]);
    await store.flush();

    const mode = fs.statSync(ledgerFile).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(await store.countRecords(), 3);

    const summaryA = await store.summarizeForRepository(
      "example-org/repo-a",
      today,
    );
    assert.deepEqual(summaryA, {
      totalCostUsd: 0.75,
      runCount: 2,
      dailyCostUsd: 0.25,
    });

    const summaryARun1 = await store.summarizeForRepository(
      "example-org/repo-a",
      today,
      "run-1",
    );
    assert.deepEqual(summaryARun1, {
      totalCostUsd: 0.25,
      runCount: 1,
      dailyCostUsd: 0.25,
    });

    const summaryB = await store.summarizeForRepository(
      "example-org/repo-b",
      today,
    );
    assert.deepEqual(summaryB, {
      totalCostUsd: 9.99,
      runCount: 1,
      dailyCostUsd: 9.99,
    });
  });

  it("rotates at maxBytes retaining at most 3 archives at 0o600", async () => {
    const ledgerFile = path.join(tmpDir, "rotate", "usage.jsonl");
    const store = new JsonlLedgerStore({
      filePath: ledgerFile,
      maxBytes: 1024,
      maxArchives: 3,
    });

    // Each JSONL row is ~320 bytes -> 20 appends trigger multiple rotations.
    for (let i = 0; i < 20; i += 1) {
      await store.append(
        makeRow({
          requestId: `req_rot_${i}`,
          runId: `run-${i}`,
          costUsd: 0.1,
        }),
      );
    }

    assert.equal(fs.existsSync(ledgerFile), true);
    assert.equal(fs.existsSync(getLedgerArchivePath(ledgerFile, 1)), true);
    assert.equal(fs.existsSync(getLedgerArchivePath(ledgerFile, 2)), true);
    assert.equal(fs.existsSync(getLedgerArchivePath(ledgerFile, 3)), true);
    assert.equal(fs.existsSync(getLedgerArchivePath(ledgerFile, 4)), false);

    for (const f of [
      ledgerFile,
      getLedgerArchivePath(ledgerFile, 1),
      getLedgerArchivePath(ledgerFile, 2),
      getLedgerArchivePath(ledgerFile, 3),
    ]) {
      assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    }

    const rows = await store.readAll();
    assert.ok(rows.length >= 4 && rows.length <= 20);
  });

  it("refuses symlink ledger path and reports unwritable ledger directory", async () => {
    const targetFile = path.join(tmpDir, "real-target.jsonl");
    fs.writeFileSync(targetFile, "", { mode: 0o600 });
    const symlinkFile = path.join(tmpDir, "symlink-ledger.jsonl");
    fs.symlinkSync(targetFile, symlinkFile);

    const symlinkStore = new JsonlLedgerStore({ filePath: symlinkFile });
    const check = await symlinkStore.checkWritable();
    assert.equal(check.ok, false);
    await assert.rejects(() => symlinkStore.append(makeRow()));

    // Parent path is a regular file -> unwritable directory
    const blockerFile = path.join(tmpDir, "not-a-dir");
    fs.writeFileSync(blockerFile, "x");
    const badDirStore = new JsonlLedgerStore({
      filePath: path.join(blockerFile, "usage.jsonl"),
    });
    const dirCheck = await badDirStore.checkWritable();
    assert.equal(dirCheck.ok, false);
  });
});

describe("SlidingWindowRateLimiter and BudgetEnforcer", () => {
  it("enforces sliding window RPM limit, resets after window, and bounds key count", () => {
    const limiter = new SlidingWindowRateLimiter({
      limit: 3,
      windowMs: 60_000,
      maxKeys: 64,
    });
    const t0 = 1_700_000_000_000;

    assert.equal(limiter.check("k1", t0).allowed, true);
    assert.equal(limiter.check("k1", t0 + 10).allowed, true);
    assert.equal(limiter.check("k1", t0 + 20).allowed, true);
    const blocked = limiter.check("k1", t0 + 30);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.resetAfterSeconds >= 1);

    // After window elapses, requests are allowed again.
    const afterWindow = limiter.check("k1", t0 + 60_001);
    assert.equal(afterWindow.allowed, true);

    // Flood keys beyond maxKeys triggers bounded pruning without throwing.
    for (let i = 0; i < 100; i += 1) {
      assert.equal(limiter.check(`flood-${i}`, t0 + 70_000).allowed, true);
    }
  });

  it("enforces step, run, PR, daily caps and concurrent in-flight reservations", () => {
    const enforcer = new BudgetEnforcer({
      dailyUsdCap: 20,
      prUsdCap: 12,
      maxStepUsd: 15,
    });
    const now = new Date("2026-12-26T15:00:00.000Z");

    // Step cap exceeded
    const stepDenied = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-step",
      tier: "standard",
      maxBudgetUsd: 16,
      estimatedInputTokens: 100,
      maxTokens: 512,
      now,
    });
    assert.equal(stepDenied.ok, false);
    if (!stepDenied.ok) {
      assert.equal(stepDenied.scope, "step");
    }

    // Concurrent race against tight per-run cap ($0.10 with ~$0.063/req estimate)
    const r1 = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-race",
      tier: "standard",
      maxBudgetUsd: 0.1,
      estimatedInputTokens: 500,
      maxTokens: 4096,
      now,
    });
    assert.equal(r1.ok, true);

    const r2 = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-race",
      tier: "standard",
      maxBudgetUsd: 0.1,
      estimatedInputTokens: 500,
      maxTokens: 4096,
      now,
    });
    assert.equal(r2.ok, false);
    if (!r2.ok) {
      assert.equal(r2.scope, "run");
    }

    // Release r1 with exact billed $0.05 (double-release is idempotent)
    if (r1.ok) {
      r1.handle.release(0.05);
      r1.handle.release(0.05);
    }
    assert.equal(enforcer.getRunSpentUsd("example-org/repo", "run-race"), 0.05);

    // PR cap ($12.00) across multiple runs on the same PR
    const pr1 = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-pr-1",
      prNumber: 42,
      tier: "standard",
      maxBudgetUsd: 15,
      estimatedInputTokens: 100,
      maxTokens: 512,
      now,
    });
    assert.equal(pr1.ok, true);
    if (pr1.ok) {
      pr1.handle.release(12);
    }
    assert.equal(enforcer.getPrSpentUsd("example-org/repo", 42), 12);

    const pr2 = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-pr-2",
      prNumber: 42,
      tier: "standard",
      maxBudgetUsd: 5,
      estimatedInputTokens: 100,
      maxTokens: 512,
      now,
    });
    assert.equal(pr2.ok, false);
    if (!pr2.ok) {
      assert.equal(pr2.scope, "pr");
    }

    // Daily cap ($20.00) via hydration
    enforcer.hydrateFromRows(
      [
        makeRow({
          repository: "example-org/other",
          runId: "run-hydrated",
          costUsd: 8,
          timestamp: now.toISOString(),
        }),
      ],
      now,
    );
    assert.equal(enforcer.getDailySpentUsd(now), 20.05);

    const dailyDenied = enforcer.reserve({
      repository: "example-org/repo",
      runId: "run-daily",
      tier: "fast",
      maxBudgetUsd: 5,
      estimatedInputTokens: 100,
      maxTokens: 256,
      now,
    });
    assert.equal(dailyDenied.ok, false);
    if (!dailyDenied.ok) {
      assert.equal(dailyDenied.scope, "daily");
    }
  });
});
