import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  computeReceiptDigest,
  type GatewayRequestV1,
  type GatewayResponseV1,
} from "@ecc-github-agents/core";

export interface StubCallRecord {
  method: string;
  url: string;
  authorization?: string;
  body?: unknown;
}

export type StubHandler = (
  req: http.IncomingMessage,
  bodyText: string,
  callIndex: number,
) => {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

export interface StartedStubServer {
  url: string;
  calls: StubCallRecord[];
  close(): Promise<void>;
}

export function makeGatewayResponse(
  req: Partial<GatewayRequestV1>,
  content: string,
  overrides: Partial<GatewayResponseV1> = {},
): GatewayResponseV1 {
  const tier = req.tier ?? "standard";
  const runId = req.runId ?? "test-run";
  const requestId = overrides.requestId ?? "req-test-001";
  const timestamp = "2026-12-26T21:00:00.000Z";
  const costUsd = overrides.costUsd ?? 0.0123;
  const repository = "example/repo";
  const digestSha256 = computeReceiptDigest({
    requestId,
    runId,
    repository,
    tier,
    costUsd,
    timestamp,
  });

  return {
    requestId,
    provider: "mock",
    model: `mock-${tier}`,
    content,
    usage: {
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 60,
    },
    costUsd,
    redactionCount: 0,
    receipt: {
      requestId,
      runId,
      repository,
      tier,
      costUsd,
      timestamp,
      digestSha256,
    },
    ...overrides,
  };
}

export async function startStubHttpServer(
  handler: StubHandler,
): Promise<StartedStubServer> {
  const calls: StubCallRecord[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      let parsedBody: unknown;
      if (bodyText.length > 0) {
        try {
          parsedBody = JSON.parse(bodyText) as unknown;
        } catch {
          parsedBody = bodyText;
        }
      }
      const callIndex = calls.length;
      calls.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        ...(typeof req.headers.authorization === "string"
          ? { authorization: req.headers.authorization }
          : {}),
        ...(parsedBody !== undefined ? { body: parsedBody } : {}),
      });

      const outcome = handler(req, bodyText, callIndex);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(outcome.headers ?? {}),
      };
      res.writeHead(outcome.status, headers);
      if (typeof outcome.body === "string") {
        res.end(outcome.body);
      } else {
        res.end(JSON.stringify(outcome.body));
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind loopback stub server");
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
  };
}

export function createTempDir(prefix = "ecc-cli-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(dirPath: string): void {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

/**
 * Dynamically constructs synthetic credential strings at runtime so static
 * secret scanners never mistake test fixtures for leaked credentials.
 */
export function makeSyntheticGitHubToken(): string {
  return ["ghp", "_", "A".repeat(36)].join("");
}

export function makeSyntheticAnthropicKey(): string {
  return ["sk", "-", "ant", "-", "api03-", "B".repeat(24)].join("");
}
