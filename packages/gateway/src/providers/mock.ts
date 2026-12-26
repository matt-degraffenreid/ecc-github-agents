import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ModelTierSchema, type ModelTier } from "@ecc-github-agents/core";
import { GatewayConfigError, type GatewayConfig } from "../config.js";
import {
  InvalidUpstreamResponseError,
  type ProviderAdapter,
  type ProviderCompletionInput,
  type ProviderCompletionOutput,
  ProviderHttpError,
} from "./types.js";

const MockScenarioEntrySchema = z.object({
  matchAgent: z.string().min(1).optional(),
  matchDimension: z.string().min(1).optional(),
  matchStage: z.string().min(1).optional(),
  matchTier: ModelTierSchema.optional(),
  status: z.number().int().min(100).max(599).optional(),
  delayMs: z.number().int().min(0).max(60_000).optional(),
  malformed: z.boolean().optional(),
  content: z.string().optional(),
  model: z.string().min(1).optional(),
  inputTokens: z.number().int().min(0).optional(),
  cachedInputTokens: z.number().int().min(0).optional(),
  outputTokens: z.number().int().min(0).optional(),
  costUsd: z.number().finite().nonnegative().optional(),
});

const MockScenarioFileSchema = z.object({
  responses: z.array(MockScenarioEntrySchema),
});

export type MockScenarioEntry = z.infer<typeof MockScenarioEntrySchema>;
export type MockScenarioFile = z.infer<typeof MockScenarioFileSchema>;

interface IndexedScenarioEntry {
  readonly entry: MockScenarioEntry;
  consumed: boolean;
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function entryMatches(
  entry: MockScenarioEntry,
  input: Pick<ProviderCompletionInput, "agent" | "tier" | "metadata">,
): boolean {
  if (entry.matchAgent !== undefined && entry.matchAgent !== input.agent) {
    return false;
  }
  if (
    entry.matchDimension !== undefined &&
    entry.matchDimension !== input.metadata?.dimension
  ) {
    return false;
  }
  if (
    entry.matchStage !== undefined &&
    entry.matchStage !== input.agent &&
    entry.matchStage !== input.metadata?.dimension
  ) {
    return false;
  }
  if (entry.matchTier !== undefined && entry.matchTier !== input.tier) {
    return false;
  }
  return true;
}

/**
 * Deterministic offline provider for unit and E2E testing.
 * Supports programmable `ECC_MOCK_SCENARIO` responses, fault/delay simulation,
 * and test-only `ECC_MOCK_CAPTURE_PATH` (strictly isolated to mock mode).
 */
export class MockProviderAdapter implements ProviderAdapter {
  readonly name = "mock" as const;
  private readonly models: GatewayConfig["models"]["mock"];
  private readonly entries: IndexedScenarioEntry[] = [];
  private readonly capturePath?: string;

  constructor(config: GatewayConfig) {
    this.models = config.models.mock;
    // Strictly honor capture path ONLY when GATEWAY_PROVIDER === "mock".
    this.capturePath =
      config.provider === "mock" ? config.mockCapturePath : undefined;

    if (config.mockScenarioPath) {
      let raw: string;
      try {
        raw = fs.readFileSync(config.mockScenarioPath, "utf8");
      } catch {
        throw new GatewayConfigError(
          "INVALID_MOCK_SCENARIO",
          `Unable to read ECC_MOCK_SCENARIO file`,
        );
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        throw new GatewayConfigError(
          "INVALID_MOCK_SCENARIO",
          `ECC_MOCK_SCENARIO contains invalid JSON`,
        );
      }

      const parsed = MockScenarioFileSchema.safeParse(parsedJson);
      if (!parsed.success) {
        throw new GatewayConfigError(
          "INVALID_MOCK_SCENARIO",
          `ECC_MOCK_SCENARIO schema validation failed`,
        );
      }

      for (const entry of parsed.data.responses) {
        this.entries.push({ entry, consumed: false });
      }
    }
  }

  resolveModel(tier: ModelTier): string {
    return this.models[tier];
  }

  isReady(): boolean {
    return true;
  }

  estimateCostFloorUsd(
    input: Pick<ProviderCompletionInput, "agent" | "tier" | "metadata">,
  ): number | undefined {
    let maxUnconsumedCost: number | undefined;
    let lastMatchCost: number | undefined;
    for (const candidate of this.entries) {
      if (!entryMatches(candidate.entry, input)) {
        continue;
      }
      if (candidate.entry.costUsd !== undefined) {
        lastMatchCost = candidate.entry.costUsd;
        if (!candidate.consumed) {
          maxUnconsumedCost =
            maxUnconsumedCost === undefined
              ? candidate.entry.costUsd
              : Math.max(maxUnconsumedCost, candidate.entry.costUsd);
        }
      }
    }
    return maxUnconsumedCost ?? lastMatchCost;
  }

  async complete(
    input: ProviderCompletionInput,
    signal: AbortSignal,
  ): Promise<ProviderCompletionOutput> {
    if (this.capturePath) {
      await this.appendCapture(input);
    }

    const matched = this.selectScenarioEntry(input);
    if (matched) {
      if (matched.delayMs && matched.delayMs > 0) {
        await sleepWithAbort(matched.delayMs, signal);
      }
      if (matched.malformed) {
        throw new InvalidUpstreamResponseError(
          this.name,
          "Simulated malformed upstream response",
        );
      }
      if (matched.status !== undefined && matched.status >= 400) {
        throw new ProviderHttpError(
          this.name,
          matched.status,
          `Simulated upstream HTTP ${matched.status}`,
        );
      }

      const inputTokens = matched.inputTokens ?? 100;
      const cachedInputTokens = Math.min(
        inputTokens,
        matched.cachedInputTokens ?? 0,
      );
      const outputTokens = matched.outputTokens ?? 50;

      return {
        model: matched.model ?? this.resolveModel(input.tier),
        content: matched.content ?? "",
        usage: {
          inputTokens,
          cachedInputTokens,
          outputTokens,
        },
        costUsdOverride: matched.costUsd,
      };
    }

    // Default deterministic offline response when no scenario entry matched.
    const totalChars =
      (input.systemPrefix?.length ?? 0) +
      input.messages.reduce((sum, m) => sum + m.content.length, 0);
    const inputTokens = Math.max(10, Math.ceil(totalChars / 4));
    const cachedInputTokens = input.systemPrefix
      ? Math.min(inputTokens, Math.ceil(input.systemPrefix.length / 4))
      : 0;
    const dimSuffix = input.metadata?.dimension
      ? ` dimension=${input.metadata.dimension}`
      : "";
    const content = `Mock completion for agent=${input.agent} tier=${input.tier}${dimSuffix}`;
    const outputTokens = Math.max(10, Math.ceil(content.length / 4));

    return {
      model: this.resolveModel(input.tier),
      content,
      usage: {
        inputTokens,
        cachedInputTokens,
        outputTokens,
      },
    };
  }

  private selectScenarioEntry(
    input: ProviderCompletionInput,
  ): MockScenarioEntry | undefined {
    let lastMatch: IndexedScenarioEntry | undefined;
    for (const candidate of this.entries) {
      if (entryMatches(candidate.entry, input)) {
        lastMatch = candidate;
        if (!candidate.consumed) {
          candidate.consumed = true;
          return candidate.entry;
        }
      }
    }
    return lastMatch?.entry;
  }

  private async appendCapture(input: ProviderCompletionInput): Promise<void> {
    if (!this.capturePath) {
      return;
    }
    const resolved = path.resolve(this.capturePath);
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
          throw new Error("ECC_MOCK_CAPTURE_PATH must not contain symbolic links");
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          break;
        }
        throw err;
      }
    }
    const dir = path.dirname(resolved);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });

    const record = {
      requestId: input.requestId,
      runId: input.runId,
      agent: input.agent,
      tier: input.tier,
      systemPrefix: input.systemPrefix,
      messages: input.messages,
      metadata: input.metadata,
    };
    const line = `${JSON.stringify(record)}\n`;
    const handle = await fs.promises.open(resolved, "a", 0o600);
    try {
      await handle.writeFile(line, "utf8");
    } finally {
      await handle.close();
    }
    await fs.promises.chmod(resolved, 0o600);
  }
}
