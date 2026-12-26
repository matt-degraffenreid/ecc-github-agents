import {
  calculateUsageCostUsd,
  type ModelTier,
  type StateStoreLedgerRowV1,
} from "@ecc-github-agents/core";

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly resetAfterSeconds: number;
  readonly limit: number;
}

export interface RateLimiter {
  check(key: string, nowMs?: number): RateLimitResult;
}

export interface SlidingWindowRateLimiterOptions {
  readonly limit: number;
  readonly windowMs?: number;
  readonly maxKeys?: number;
}

/**
 * Bounded-memory sliding-window RPM rate limiter.
 */
export class SlidingWindowRateLimiter implements RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.limit = Math.max(1, Math.floor(options.limit));
    this.windowMs = Math.max(1000, Math.floor(options.windowMs ?? 60_000));
    this.maxKeys = Math.max(64, Math.floor(options.maxKeys ?? 10_000));
  }

  check(key: string, nowMs: number = Date.now()): RateLimitResult {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.limit) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const resetAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - nowMs) / 1000),
      );
      return {
        allowed: false,
        remaining: 0,
        resetAfterSeconds,
        limit: this.limit,
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxKeys) {
      this.pruneStaleKeys(cutoff);
    }

    const oldest = active[0] ?? nowMs;
    const resetAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + this.windowMs - nowMs) / 1000),
    );
    return {
      allowed: true,
      remaining: Math.max(0, this.limit - active.length),
      resetAfterSeconds,
      limit: this.limit,
    };
  }

  private pruneStaleKeys(cutoff: number): void {
    for (const [k, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, active);
      }
    }
    // Enforce hard cap by evicting oldest insertion entries if still above limit.
    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}

export type BudgetLimitScope = "step" | "run" | "pr" | "daily";

export interface BudgetReservationRequest {
  readonly repository: string;
  readonly runId: string;
  readonly prNumber?: number;
  readonly tier: ModelTier;
  readonly maxBudgetUsd: number;
  readonly estimatedInputTokens: number;
  readonly maxTokens: number;
  readonly now?: Date;
}

export interface BudgetReservationHandle {
  readonly reservedUsd: number;
  release(actualCostUsd?: number): void;
}

export type BudgetReservationResult =
  | { readonly ok: true; readonly handle: BudgetReservationHandle }
  | {
      readonly ok: false;
      readonly scope: BudgetLimitScope;
      readonly spentUsd: number;
      readonly pendingReservedUsd: number;
      readonly limitUsd: number;
    };

export interface BudgetEnforcerOptions {
  readonly dailyUsdCap: number;
  readonly prUsdCap: number;
  readonly maxStepUsd?: number;
}

function roundUsd(value: number): number {
  return Math.round(Math.max(0, value) * 1_000_000) / 1_000_000;
}

function utcDateKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

const MIN_RESERVATION_USD = 0.0001;
const MAX_TRACKED_RUNS = 20_000;

/**
 * Synchronous in-process USD budget enforcer with atomic pending reservations
 * preventing concurrent requests from racing past step, run, PR, or daily caps.
 */
export class BudgetEnforcer {
  private readonly dailyUsdCap: number;
  private readonly prUsdCap: number;
  private readonly maxStepUsd?: number;

  private readonly runSpent = new Map<string, number>();
  private readonly runPending = new Map<string, number>();
  private readonly prSpent = new Map<string, number>();
  private readonly prPending = new Map<string, number>();
  private readonly dailySpent = new Map<string, number>();
  private readonly dailyPending = new Map<string, number>();

  constructor(options: BudgetEnforcerOptions) {
    this.dailyUsdCap = options.dailyUsdCap;
    this.prUsdCap = options.prUsdCap;
    this.maxStepUsd = options.maxStepUsd;
  }

  hydrateFromRows(
    rows: readonly StateStoreLedgerRowV1[],
    now: Date = new Date(),
  ): void {
    const today = utcDateKey(now);
    for (const row of rows) {
      if (row.costUsd <= 0) {
        continue;
      }
      const runKey = `${row.repository}::${row.runId}`;
      this.runSpent.set(
        runKey,
        roundUsd((this.runSpent.get(runKey) ?? 0) + row.costUsd),
      );

      if (row.timestamp.slice(0, 10) === today) {
        this.dailySpent.set(
          today,
          roundUsd((this.dailySpent.get(today) ?? 0) + row.costUsd),
        );
      }
    }
    this.pruneOldState(today);
  }

  reserve(req: BudgetReservationRequest): BudgetReservationResult {
    const now = req.now ?? new Date();
    const today = utcDateKey(now);
    this.pruneOldState(today);

    const runKey = `${req.repository}::${req.runId}`;
    const prKey =
      req.prNumber !== undefined
        ? `${req.repository}#pr-${req.prNumber}`
        : undefined;

    const rawEstimate = Math.max(
      MIN_RESERVATION_USD,
      calculateUsageCostUsd(req.tier, {
        inputTokens: Math.max(1, req.estimatedInputTokens),
        outputTokens: Math.max(1, req.maxTokens),
      }),
    );

    if (this.maxStepUsd !== undefined && req.maxBudgetUsd > this.maxStepUsd) {
      return {
        ok: false,
        scope: "step",
        spentUsd: 0,
        pendingReservedUsd: 0,
        limitUsd: this.maxStepUsd,
      };
    }

    const rSpent = this.runSpent.get(runKey) ?? 0;
    const rPending = this.runPending.get(runKey) ?? 0;
    if (
      rSpent + rPending >= req.maxBudgetUsd ||
      (rPending > 0 && rSpent + rPending + rawEstimate > req.maxBudgetUsd)
    ) {
      return {
        ok: false,
        scope: "run",
        spentUsd: roundUsd(rSpent),
        pendingReservedUsd: roundUsd(rPending),
        limitUsd: req.maxBudgetUsd,
      };
    }

    let pSpent = 0;
    let pPending = 0;
    if (prKey !== undefined) {
      pSpent = this.prSpent.get(prKey) ?? 0;
      pPending = this.prPending.get(prKey) ?? 0;
      if (
        pSpent + pPending >= this.prUsdCap ||
        (pPending > 0 && pSpent + pPending + rawEstimate > this.prUsdCap)
      ) {
        return {
          ok: false,
          scope: "pr",
          spentUsd: roundUsd(pSpent),
          pendingReservedUsd: roundUsd(pPending),
          limitUsd: this.prUsdCap,
        };
      }
    }

    const dSpent = this.dailySpent.get(today) ?? 0;
    const dPending = this.dailyPending.get(today) ?? 0;
    if (
      dSpent + dPending >= this.dailyUsdCap ||
      (dPending > 0 && dSpent + dPending + rawEstimate > this.dailyUsdCap)
    ) {
      return {
        ok: false,
        scope: "daily",
        spentUsd: roundUsd(dSpent),
        pendingReservedUsd: roundUsd(dPending),
        limitUsd: this.dailyUsdCap,
      };
    }

    const remainingRun = Math.max(0, req.maxBudgetUsd - (rSpent + rPending));
    const remainingDaily = Math.max(0, this.dailyUsdCap - (dSpent + dPending));
    const remainingPr =
      prKey !== undefined
        ? Math.max(0, this.prUsdCap - (pSpent + pPending))
        : Number.POSITIVE_INFINITY;
    const minRemaining = Math.min(remainingRun, remainingDaily, remainingPr);
    const reservedUsd = roundUsd(Math.min(minRemaining, rawEstimate));

    // Atomically commit reservation synchronously before any await.
    this.runPending.set(runKey, roundUsd(rPending + reservedUsd));
    this.dailyPending.set(today, roundUsd(dPending + reservedUsd));
    if (prKey !== undefined) {
      this.prPending.set(prKey, roundUsd(pPending + reservedUsd));
    }

    let released = false;
    const release = (actualCostUsd = 0): void => {
      if (released) {
        return;
      }
      released = true;

      const billed = Number.isFinite(actualCostUsd)
        ? roundUsd(Math.max(0, actualCostUsd))
        : 0;

      const nextRunPending = roundUsd(
        (this.runPending.get(runKey) ?? 0) - reservedUsd,
      );
      if (nextRunPending <= 0) {
        this.runPending.delete(runKey);
      } else {
        this.runPending.set(runKey, nextRunPending);
      }

      const nextDailyPending = roundUsd(
        (this.dailyPending.get(today) ?? 0) - reservedUsd,
      );
      if (nextDailyPending <= 0) {
        this.dailyPending.delete(today);
      } else {
        this.dailyPending.set(today, nextDailyPending);
      }

      if (prKey !== undefined) {
        const nextPrPending = roundUsd(
          (this.prPending.get(prKey) ?? 0) - reservedUsd,
        );
        if (nextPrPending <= 0) {
          this.prPending.delete(prKey);
        } else {
          this.prPending.set(prKey, nextPrPending);
        }
      }

      if (billed > 0) {
        this.runSpent.set(
          runKey,
          roundUsd((this.runSpent.get(runKey) ?? 0) + billed),
        );
        this.dailySpent.set(
          today,
          roundUsd((this.dailySpent.get(today) ?? 0) + billed),
        );
        if (prKey !== undefined) {
          this.prSpent.set(
            prKey,
            roundUsd((this.prSpent.get(prKey) ?? 0) + billed),
          );
        }
      }
    };

    return {
      ok: true,
      handle: {
        reservedUsd,
        release,
      },
    };
  }

  getDailySpentUsd(now: Date = new Date()): number {
    return roundUsd(this.dailySpent.get(utcDateKey(now)) ?? 0);
  }

  getRunSpentUsd(repository: string, runId: string): number {
    return roundUsd(this.runSpent.get(`${repository}::${runId}`) ?? 0);
  }

  getPrSpentUsd(repository: string, prNumber: number): number {
    return roundUsd(this.prSpent.get(`${repository}#pr-${prNumber}`) ?? 0);
  }

  private pruneOldState(today: string): void {
    for (const dateKey of this.dailySpent.keys()) {
      if (dateKey !== today) {
        this.dailySpent.delete(dateKey);
      }
    }
    for (const dateKey of this.dailyPending.keys()) {
      if (dateKey !== today && (this.dailyPending.get(dateKey) ?? 0) <= 0) {
        this.dailyPending.delete(dateKey);
      }
    }
    while (this.runSpent.size > MAX_TRACKED_RUNS) {
      const oldest = this.runSpent.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.runSpent.delete(oldest);
    }
    while (this.prSpent.size > MAX_TRACKED_RUNS) {
      const oldest = this.prSpent.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.prSpent.delete(oldest);
    }
  }
}
