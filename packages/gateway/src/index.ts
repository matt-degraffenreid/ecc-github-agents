import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createLogger } from "@ecc-github-agents/core";
import { GatewayConfigError, loadGatewayConfig } from "./config.js";
import { createGatewayServer } from "./server.js";

export * from "./config.js";
export * from "./auth/oidc-verifier.js";
export * from "./budget/rate-and-budget.js";
export * from "./ledger/jsonl-ledger.js";
export * from "./providers/index.js";
export * from "./server.js";

function isExecutedDirectly(): boolean {
  try {
    return (
      Boolean(process.argv[1]) &&
      fs.realpathSync(process.argv[1] as string) ===
        fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

async function runCliEntrypoint(): Promise<void> {
  const logger = createLogger({
    level: "info",
    component: "gateway",
    stream: process.stdout,
    errorStream: process.stderr,
  });

  let instance: ReturnType<typeof createGatewayServer>;
  try {
    const config = loadGatewayConfig(process.env);
    instance = createGatewayServer(config);
    await instance.start();
  } catch (err) {
    const code = err instanceof GatewayConfigError ? err.code : "STARTUP_FAILED";
    const message =
      err instanceof Error ? err.message : "Gateway startup failed";
    logger.critical("gateway_startup_failed", { code, message });
    process.exit(1);
    return;
  }

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info("gateway_shutdown_started", { signal });
    void instance
      .close(10_000)
      .then(() => {
        logger.info("gateway_shutdown_complete", { signal });
        process.exit(0);
      })
      .catch(() => {
        process.exit(1);
      });
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

if (isExecutedDirectly()) {
  void runCliEntrypoint();
}
