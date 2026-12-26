import type { ContextGateMode } from "../config/env.js";
import { CliError } from "../errors.js";

export type ContextPriority = "high" | "medium" | "low";

export interface ContextSegment {
  id: string;
  content: string;
  priority: ContextPriority;
}

export interface ContextGateOptions {
  mode?: ContextGateMode;
  maxTokens?: number;
  warnThresholdPct?: number;
  hardStopThresholdPct?: number;
}

export interface ContextGateEvaluation {
  action: "allow" | "trim" | "warn_over_limit";
  usagePct: number;
  rawTokens: number;
  finalTokens: number;
  maxTokens: number;
  warning: boolean;
  trimmedIds: string[];
  segments: ContextSegment[];
}

export class ContextGateExceededError extends CliError {
  readonly usagePct: number;
  readonly rawTokens: number;
  readonly maxTokens: number;

  constructor(usagePct: number, rawTokens: number, maxTokens: number) {
    super(
      "CONTEXT_GATE_EXCEEDED",
      `Context usage ${usagePct.toFixed(1)}% (${rawTokens}/${maxTokens} tokens) reached hard-stop threshold`,
      2,
    );
    this.name = "ContextGateExceededError";
    this.usagePct = usagePct;
    this.rawTokens = rawTokens;
    this.maxTokens = maxTokens;
  }
}

export function estimateTokens(text: string): number {
  const bytes = Buffer.byteLength(text, "utf8");
  return Math.ceil(bytes / 4);
}

/**
 * Enforces the `lean@1` / runtime context budget gate (`ECC_CONTEXT_GATE_MODE`):
 * - `< 90%`: passes all segments unchanged.
 * - `>= 90%` and `< 96%`: trims low-priority (then medium-priority if needed)
 *   segments and emits warning telemetry.
 * - `>= 96%`: under `enforce`, throws `ContextGateExceededError` (exit `2`);
 *   under `warn`, trims non-high segments and continues with warning telemetry.
 */
export class ContextGate {
  readonly mode: ContextGateMode;
  readonly maxTokens: number;
  readonly warnThresholdPct: number;
  readonly hardStopThresholdPct: number;

  constructor(options: ContextGateOptions = {}) {
    this.mode = options.mode ?? "enforce";
    this.maxTokens = options.maxTokens ?? 8000;
    this.warnThresholdPct = options.warnThresholdPct ?? 90;
    this.hardStopThresholdPct = options.hardStopThresholdPct ?? 96;
  }

  evaluate(segments: readonly ContextSegment[]): ContextGateEvaluation {
    const rawTokens = segments.reduce(
      (sum, seg) => sum + estimateTokens(seg.content),
      0,
    );
    const usagePct =
      this.maxTokens > 0 ? (rawTokens / this.maxTokens) * 100 : 100;

    if (usagePct >= this.hardStopThresholdPct) {
      if (this.mode === "enforce") {
        throw new ContextGateExceededError(usagePct, rawTokens, this.maxTokens);
      }
      const kept: ContextSegment[] = [];
      const trimmedIds: string[] = [];
      for (const seg of segments) {
        if (seg.priority === "high") {
          kept.push(seg);
        } else {
          trimmedIds.push(seg.id);
        }
      }
      const finalTokens = kept.reduce(
        (sum, seg) => sum + estimateTokens(seg.content),
        0,
      );
      return {
        action: "warn_over_limit",
        usagePct: Math.round(usagePct * 100) / 100,
        rawTokens,
        finalTokens,
        maxTokens: this.maxTokens,
        warning: true,
        trimmedIds,
        segments: kept,
      };
    }

    if (usagePct >= this.warnThresholdPct) {
      const targetTokens = Math.floor(
        (this.maxTokens * (this.warnThresholdPct - 5)) / 100,
      );
      const trimmedIds: string[] = [];
      const kept: ContextSegment[] = [];
      let currentTokens = rawTokens;

      for (const seg of segments) {
        if (seg.priority === "low" && currentTokens > targetTokens) {
          trimmedIds.push(seg.id);
          currentTokens -= estimateTokens(seg.content);
        } else {
          kept.push(seg);
        }
      }

      const finalKept: ContextSegment[] = [];
      for (const seg of kept) {
        if (seg.priority === "medium" && currentTokens > targetTokens) {
          trimmedIds.push(seg.id);
          currentTokens -= estimateTokens(seg.content);
        } else {
          finalKept.push(seg);
        }
      }

      const finalTokens = finalKept.reduce(
        (sum, seg) => sum + estimateTokens(seg.content),
        0,
      );
      return {
        action: "trim",
        usagePct: Math.round(usagePct * 100) / 100,
        rawTokens,
        finalTokens,
        maxTokens: this.maxTokens,
        warning: true,
        trimmedIds,
        segments: finalKept,
      };
    }

    return {
      action: "allow",
      usagePct: Math.round(usagePct * 100) / 100,
      rawTokens,
      finalTokens: rawTokens,
      maxTokens: this.maxTokens,
      warning: false,
      trimmedIds: [],
      segments: [...segments],
    };
  }
}
