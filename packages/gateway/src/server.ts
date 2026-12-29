import crypto from "node:crypto";
import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  createLogger,
  type StructuredLogger,
  type WritableLogStream,
} from "@ecc-github-agents/core";
import {
  AuthError,
  OidcVerifier,
  type AuthenticatedCaller,
  type OidcVerifierOptions,
} from "./auth/oidc-verifier.js";
import {
  BudgetEnforcer,
  SlidingWindowRateLimiter,
  type RateLimiter,
} from "./budget/rate-and-budget.js";
import type { GatewayConfig } from "./config.js";
import { JsonlLedgerStore, type LedgerStore } from "./ledger/jsonl-ledger.js";
import {
  createProviderAdapter,
  type FetchLike,
  type ProviderAdapter,
} from "./providers/index.js";
import { handleCompleteRequest } from "./server-complete.js";
import {
  DEFAULT_SECURITY_HEADERS,
  deriveCallerRateLimitKey,
  derivePreAuthRateLimitKey,
  writeJsonResponse,
  type GatewayRequestContext,
} from "./server-http.js";

export { DEFAULT_SECURITY_HEADERS, derivePreAuthRateLimitKey };

export interface GatewayServerOptions {
  readonly ledger?: LedgerStore;
  readonly rateLimiter?: RateLimiter;
  readonly callerRateLimiter?: RateLimiter;
  readonly budgetEnforcer?: BudgetEnforcer;
  readonly verifier?: OidcVerifier;
  readonly verifierOptions?: OidcVerifierOptions;
  readonly provider?: ProviderAdapter;
  readonly fetchImpl?: FetchLike;
  readonly logger?: StructuredLogger;
  readonly logStream?: WritableLogStream;
  readonly errorLogStream?: WritableLogStream;
  readonly retryMaxAttempts?: number;
  readonly retryBaseDelayMs?: number;
  readonly now?: () => Date;
}

export interface BoundAddress {
  readonly host: string;
  readonly port: number;
}

export interface GatewayServerInstance {
  readonly server: Server;
  readonly config: GatewayConfig;
  readonly ledger: LedgerStore;
  readonly rateLimiter: RateLimiter;
  readonly budgetEnforcer: BudgetEnforcer;
  readonly verifier: OidcVerifier;
  readonly provider: ProviderAdapter;
  start(): Promise<BoundAddress>;
  close(timeoutMs?: number): Promise<void>;
}

export function createGatewayServer(
  config: GatewayConfig,
  options: GatewayServerOptions = {},
): GatewayServerInstance {
  const nowFn = options.now ?? (() => new Date());
  const startedAtMs = nowFn().getTime();

  const logStream = options.logStream ?? process.stdout;
  const errorLogStream =
    options.errorLogStream ?? options.logStream ?? process.stdout;

  const logger =
    options.logger ??
    createLogger({
      level: config.logLevel,
      component: "gateway",
      stream: logStream,
      errorStream: errorLogStream,
    });

  const ledger: LedgerStore =
    options.ledger ??
    new JsonlLedgerStore({
      filePath: config.ledgerPath,
      maxBytes: config.ledgerMaxBytes,
    });

  const rateLimiter: RateLimiter =
    options.rateLimiter ??
    new SlidingWindowRateLimiter({
      limit: config.rpmLimit,
    });

  const callerRateLimiter: RateLimiter =
    options.callerRateLimiter ??
    new SlidingWindowRateLimiter({
      limit: config.rpmLimit,
    });

  const budgetEnforcer: BudgetEnforcer =
    options.budgetEnforcer ??
    new BudgetEnforcer({
      dailyUsdCap: config.dailyUsdCap,
      prUsdCap: config.prUsdCap,
      maxStepUsd: config.maxStepUsd,
    });

  const verifier: OidcVerifier =
    options.verifier ?? new OidcVerifier(config, options.verifierOptions);

  const provider: ProviderAdapter =
    options.provider ?? createProviderAdapter(config, options.fetchImpl);

  const retryMaxAttempts = options.retryMaxAttempts ?? 3;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 150;

  let hydrated = false;
  const ensureHydrated = async (): Promise<void> => {
    if (hydrated) {
      return;
    }
    hydrated = true;
    try {
      const existingRows = await ledger.readAll();
      budgetEnforcer.hydrateFromRows(existingRows, nowFn());
    } catch {
      // Non-fatal if ledger directory is not yet initialized; /readyz surfaces writability.
    }
  };

  const logHttpOutcome = (
    statusCode: number,
    fields: Record<string, unknown>,
  ): void => {
    if (statusCode >= 500) {
      logger.error("http_request_error", { statusCode, ...fields });
    } else if (statusCode >= 400) {
      logger.warn("http_request_rejected", { statusCode, ...fields });
    } else {
      logger.info("http_request_completed", { statusCode, ...fields });
    }
  };

  const reqContext: GatewayRequestContext = {
    config,
    ledger,
    rateLimiter,
    callerRateLimiter,
    budgetEnforcer,
    verifier,
    provider,
    retryMaxAttempts,
    retryBaseDelayMs,
    now: nowFn,
    ensureHydrated,
    logHttpOutcome,
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const requestId = `req_${crypto.randomUUID()}`;
    const reqStartMs = Date.now();
    const method = (req.method ?? "GET").toUpperCase();

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      writeJsonResponse(
        res,
        400,
        { error: { code: "INVALID_REQUEST", message: "Malformed request URL" } },
        { "x-request-id": requestId },
      );
      logHttpOutcome(400, {
        requestId,
        method,
        path: "invalid",
        errorCode: "INVALID_REQUEST",
        latencyMs: Date.now() - reqStartMs,
      });
      return;
    }

    const pathname = parsedUrl.pathname;

    if (pathname === "/healthz") {
      if (method !== "GET") {
        writeJsonResponse(
          res,
          405,
          { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } },
          { allow: "GET", "x-request-id": requestId },
        );
        logHttpOutcome(405, {
          requestId,
          method,
          path: pathname,
          errorCode: "METHOD_NOT_ALLOWED",
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      const uptimeSeconds = Math.max(
        0,
        Math.floor((nowFn().getTime() - startedAtMs) / 1000),
      );
      writeJsonResponse(
        res,
        200,
        {
          status: "ok",
          provider: config.provider,
          authMode: config.authMode,
          uptimeSeconds,
        },
        { "x-request-id": requestId },
      );
      return;
    }

    if (pathname === "/readyz") {
      if (method !== "GET") {
        writeJsonResponse(
          res,
          405,
          { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } },
          { allow: "GET", "x-request-id": requestId },
        );
        logHttpOutcome(405, {
          requestId,
          method,
          path: pathname,
          errorCode: "METHOD_NOT_ALLOWED",
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      if (!provider.isReady()) {
        writeJsonResponse(
          res,
          503,
          { status: "unready", reason: "provider_not_ready" },
          { "x-request-id": requestId },
        );
        logHttpOutcome(503, {
          requestId,
          method,
          path: pathname,
          errorCode: "NOT_READY",
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      const writable = await ledger.checkWritable();
      if (!writable.ok) {
        writeJsonResponse(
          res,
          503,
          { status: "unready", reason: writable.reason },
          { "x-request-id": requestId },
        );
        logHttpOutcome(503, {
          requestId,
          method,
          path: pathname,
          errorCode: "NOT_READY",
          reason: writable.reason,
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      const records = await ledger.countRecords();
      writeJsonResponse(
        res,
        200,
        { status: "ready", records },
        { "x-request-id": requestId },
      );
      return;
    }

    if (pathname === "/v1/ledger/summary") {
      if (method !== "GET") {
        writeJsonResponse(
          res,
          405,
          { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } },
          { allow: "GET", "x-request-id": requestId },
        );
        logHttpOutcome(405, {
          requestId,
          method,
          path: pathname,
          errorCode: "METHOD_NOT_ALLOWED",
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      const preAuthRl = rateLimiter.check(
        derivePreAuthRateLimitKey(req, config.trustedProxyHops),
        nowFn().getTime(),
      );
      if (!preAuthRl.allowed) {
        writeJsonResponse(
          res,
          429,
          { error: { code: "RATE_LIMITED", message: "Rate limit exceeded" } },
          {
            "retry-after": String(preAuthRl.resetAfterSeconds),
            "x-ratelimit-limit": String(preAuthRl.limit),
            "x-ratelimit-remaining": "0",
            "x-request-id": requestId,
          },
        );
        logHttpOutcome(429, {
          requestId,
          method,
          path: pathname,
          errorCode: "RATE_LIMITED",
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      let caller: AuthenticatedCaller;
      try {
        caller = await verifier.verify({
          authorizationHeader: req.headers.authorization,
          remoteAddress: req.socket.remoteAddress,
        });
      } catch (err) {
        const authErr =
          err instanceof AuthError
            ? err
            : new AuthError(401, "INVALID_TOKEN", "Authentication failed");
        writeJsonResponse(
          res,
          authErr.statusCode,
          { error: { code: authErr.code, message: authErr.message } },
          { "x-request-id": requestId },
        );
        logHttpOutcome(authErr.statusCode, {
          requestId,
          method,
          path: pathname,
          errorCode: authErr.code,
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      const rl = callerRateLimiter.check(
        deriveCallerRateLimitKey(caller),
        nowFn().getTime(),
      );
      if (!rl.allowed) {
        writeJsonResponse(
          res,
          429,
          { error: { code: "RATE_LIMITED", message: "Rate limit exceeded" } },
          {
            "retry-after": String(rl.resetAfterSeconds),
            "x-ratelimit-limit": String(rl.limit),
            "x-ratelimit-remaining": "0",
            "x-request-id": requestId,
          },
        );
        logHttpOutcome(429, {
          requestId,
          method,
          path: pathname,
          repository: caller.repository,
          errorCode: "RATE_LIMITED",
          latencyMs: Date.now() - reqStartMs,
        });
        return;
      }

      const runIdFilter =
        parsedUrl.searchParams.get("runId")?.trim() || undefined;
      const summary = await ledger.summarizeForRepository(
        caller.repository,
        nowFn(),
        runIdFilter,
      );

      writeJsonResponse(res, 200, summary, {
        "x-request-id": requestId,
        "x-ratelimit-limit": String(rl.limit),
        "x-ratelimit-remaining": String(rl.remaining),
      });
      logHttpOutcome(200, {
        requestId,
        method,
        path: pathname,
        repository: caller.repository,
        latencyMs: Date.now() - reqStartMs,
      });
      return;
    }

    if (pathname === "/v1/complete") {
      await handleCompleteRequest(
        reqContext,
        req,
        res,
        requestId,
        reqStartMs,
        method,
        pathname,
      );
      return;
    }

    writeJsonResponse(
      res,
      404,
      { error: { code: "NOT_FOUND", message: "Route not found" } },
      { "x-request-id": requestId },
    );
    logHttpOutcome(404, {
      requestId,
      method,
      path: pathname,
      errorCode: "NOT_FOUND",
      latencyMs: Date.now() - reqStartMs,
    });
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.writableEnded) {
        writeJsonResponse(res, 500, {
          error: {
            code: "INTERNAL_ERROR",
            message: "Internal gateway error",
          },
        });
      }
      logger.error("http_unhandled_error", {
        method: req.method ?? "UNKNOWN",
      });
    });
  });

  const start = async (): Promise<BoundAddress> => {
    await ensureHydrated();
    return new Promise((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off("error", onError);
        const addr = server.address() as AddressInfo | null;
        const boundHost = addr?.address ?? config.host;
        const boundPort = addr?.port ?? config.port;
        logStream.write(
          `${JSON.stringify({
            level: "info",
            event: "gateway_listening",
            host: boundHost,
            port: boundPort,
            authMode: config.authMode,
            provider: config.provider,
          })}\n`,
        );
        resolve({ host: boundHost, port: boundPort });
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(config.port, config.host);
    });
  };

  const close = async (timeoutMs = 10_000): Promise<void> => {
    await new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, timeoutMs);
      timer.unref();

      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      server.closeIdleConnections?.();
    });
    await ledger.flush();
  };

  return {
    server,
    config,
    ledger,
    rateLimiter,
    budgetEnforcer,
    verifier,
    provider,
    start,
    close,
  };
}
