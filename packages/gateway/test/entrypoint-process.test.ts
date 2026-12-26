import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENTRYPOINT = path.resolve(__dirname, "../dist/index.js");

describe("Gateway CLI entrypoint lifecycle & main-module guard", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-gw-proc-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("starts on 127.0.0.1:0 when executed directly, emits gateway_listening, serves /healthz, and exits 0 on SIGTERM", async () => {
    const devToken = crypto.randomBytes(24).toString("hex");
    const ledgerPath = path.join(tmpDir, "proc-usage.jsonl");

    const child = spawn(process.execPath, [ENTRYPOINT], {
      env: {
        PATH: process.env.PATH,
        GATEWAY_HOST: "127.0.0.1",
        GATEWAY_PORT: "0",
        GATEWAY_AUTH_MODE: "dev-loopback",
        GATEWAY_DEV_TOKEN: devToken,
        GATEWAY_PROVIDER: "mock",
        GATEWAY_LEDGER_PATH: ledgerPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdoutBuf = "";
    const listening = await new Promise<{ host: string; port: number }>(
      (resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for gateway_listening; stdout=${stdoutBuf}`));
        }, 5000);

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8");
          for (const line of stdoutBuf.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("{")) continue;
            try {
              const obj = JSON.parse(trimmed) as Record<string, unknown>;
              if (obj.event === "gateway_listening") {
                clearTimeout(timeout);
                resolve({
                  host: String(obj.host),
                  port: Number(obj.port),
                });
              }
            } catch {
              // wait for complete line
            }
          }
        });

        child.once("exit", (code) => {
          clearTimeout(timeout);
          reject(new Error(`Gateway exited prematurely with code ${code}`));
        });
      },
    );

    try {
      assert.equal(listening.host, "127.0.0.1");
      assert.ok(listening.port > 0);

      const res = await fetch(
        `http://${listening.host}:${listening.port}/healthz`,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { status: string };
      assert.equal(body.status, "ok");

      const exitCode = await new Promise<number | null>((resolve) => {
        child.once("exit", (code) => resolve(code));
        child.kill("SIGTERM");
      });
      assert.equal(exitCode, 0);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }
  });

  it("refuses startup (exit 1) when dev-loopback is used under GITHUB_ACTIONS=true or oidc misses allowlist", () => {
    const devToken = crypto.randomBytes(24).toString("hex");
    const ciAttempt = spawnSync(process.execPath, [ENTRYPOINT], {
      env: {
        PATH: process.env.PATH,
        GITHUB_ACTIONS: "true",
        GATEWAY_HOST: "127.0.0.1",
        GATEWAY_PORT: "0",
        GATEWAY_AUTH_MODE: "dev-loopback",
        GATEWAY_DEV_TOKEN: devToken,
        GATEWAY_PROVIDER: "mock",
      },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(ciAttempt.status, 1);
    assert.equal(ciAttempt.stdout.includes("gateway_listening"), false);
    assert.match(ciAttempt.stderr, /UNSAFE_DEV_LOOPBACK/);

    const oidcMissingRepo = spawnSync(process.execPath, [ENTRYPOINT], {
      env: {
        PATH: process.env.PATH,
        GATEWAY_HOST: "127.0.0.1",
        GATEWAY_PORT: "0",
        GATEWAY_AUTH_MODE: "oidc",
        GATEWAY_PROVIDER: "mock",
      },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(oidcMissingRepo.status, 1);
    assert.match(oidcMissingRepo.stderr, /MISSING_REPO_ALLOWLIST/);
  });

  it("does not bind a port or emit gateway_listening when imported programmatically via node -e", () => {
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `import(${JSON.stringify(ENTRYPOINT)}).then((m) => { console.log(typeof m.createGatewayServer); })`,
      ],
      {
        env: {
          PATH: process.env.PATH,
          GATEWAY_AUTH_MODE: "oidc",
        },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "function");
    assert.equal(result.stdout.includes("gateway_listening"), false);
  });
});
