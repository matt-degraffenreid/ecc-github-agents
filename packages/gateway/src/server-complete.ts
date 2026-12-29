import type { IncomingMessage, ServerResponse } from "node:http";
import {
  calculateUsageCostUsd,
  GatewayRequestSchema,
  GatewayResponseSchema,
  redactSecrets,
  type GatewayMessage,
  type GatewayResponseV1,
} from "@ecc-github-agents/core";
import { AuthError, type AuthenticatedCaller } from "./auth/oidc-verifier.js";
import { withUpstreamRetry } from "./providers/index.js";
import {
  buildLedgerRow,
  buildSignedReceipt,
  classifyUpstreamError,
  deriveCallerRateLimitKey,
  derivePreAuthRateLimitKey,
  parseJsonMediaType,
  PayloadTooLargeError,
  readBoundedBody,
  roundUsd,
  writeJsonResponse,
  type GatewayRequestContext,
} from "./server-http.js";

/**
 * Handles `POST /v1/complete` enforcing strict precedence:
 * 1) Method allowlist (405)
 * 2) Sliding-window RPM limiter (429)
 * 3) AuthN/AuthZ before reading body (401/403)
 * 4) Content-Length (413), Content-Type (415), streaming byte cap (413)
 * 5) JSON parse + Zod schema validation (400)
 * 6) Synchronous in-process USD budget reservation (402)
 * 7) Outbound secret redaction
 * 8) Upstream dispatch with narrow retry + authoritative billing + ledger append
 */
export async function handleCompleteRequest(
  ctx: GatewayRequestContext,
  req: IncomingMessage,
  res: ServerResponse,
  requestId: string,
  reqStartMs: number,
  method: string,
  pathname: string,
): Promise<void> {
  const {
    config,
    ledger,
    rateLimiter,
    callerRateLimiter,
    budgetEnforcer,
    verifier,
    provider,
    retryMaxAttempts,
    retryBaseDelayMs,
    now,
    ensureHydrated,
    logHttpOutcome,
  } = ctx;

  const fail = (
    statusCode: number,
    code: string,
    message: string,
    extraHeaders?: Record<string, string>,
    logExtra?: Record<string, unknown>,
    onFinish?: () => void,
  ): void => {
    writeJsonResponse(
      res,
      statusCode,
      { error: { code, message } },
      { "x-request-id": requestId, ...extraHeaders },
      onFinish,
    );
    logHttpOutcome(statusCode, {
      requestId,
      method,
      path: pathname,
      errorCode: code,
      latencyMs: Date.now() - reqStartMs,
      ...logExtra,
    });
  };

  // (1) HTTP Method Allowlist
  if (method !== "POST") {
    fail(405, "METHOD_NOT_ALLOWED", "Method not allowed", { allow: "POST" });
    return;
  }

  // (2) Pre-auth IP Sliding-Window RPM Rate Limiter (immune to varying Authorization nonces)
  const preAuthRl = rateLimiter.check(
    derivePreAuthRateLimitKey(req, config.trustedProxyHops),
    now().getTime(),
  );
  if (!preAuthRl.allowed) {
    fail(429, "RATE_LIMITED", "Rate limit exceeded", {
      "retry-after": String(preAuthRl.resetAfterSeconds),
      "x-ratelimit-limit": String(preAuthRl.limit),
      "x-ratelimit-remaining": "0",
    });
    return;
  }

  // (3) AuthN + AuthZ BEFORE reading body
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
    fail(authErr.statusCode, authErr.code, authErr.message);
    return;
  }

  const repoLog = { repository: caller.repository };

  // (3b) Post-auth caller-scoped rate limit (repo + workflow)
  const rl = callerRateLimiter.check(
    deriveCallerRateLimitKey(caller),
    now().getTime(),
  );
  if (!rl.allowed) {
    fail(
      429,
      "RATE_LIMITED",
      "Rate limit exceeded",
      {
        "retry-after": String(rl.resetAfterSeconds),
        "x-ratelimit-limit": String(rl.limit),
        "x-ratelimit-remaining": "0",
      },
      repoLog,
    );
    return;
  }

  // (4a) Content-Length pre-check BEFORE reading body
  const rawContentLength = req.headers["content-length"];
  if (rawContentLength !== undefined) {
    const parsedLength = Number(rawContentLength);
    if (
      !Number.isFinite(parsedLength) ||
      !Number.isInteger(parsedLength) ||
      parsedLength < 0
    ) {
      fail(400, "INVALID_REQUEST", "Invalid Content-Length header", undefined, repoLog);
      return;
    }
    if (parsedLength > config.maxBodyBytes) {
      fail(
        413,
        "PAYLOAD_TOO_LARGE",
        `Payload exceeds maximum size of ${config.maxBodyBytes} bytes`,
        { connection: "close" },
        repoLog,
        () => req.destroy(),
      );
      return;
    }
  }

  // (4b) Content-Type JSON check
  if (parseJsonMediaType(req.headers["content-type"]) !== "application/json") {
    fail(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json",
      undefined,
      repoLog,
    );
    return;
  }

  // (4c) Streaming byte cap check
  let rawBody: string;
  try {
    rawBody = await readBoundedBody(req, config.maxBodyBytes);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      fail(
        413,
        "PAYLOAD_TOO_LARGE",
        `Payload exceeds maximum size of ${config.maxBodyBytes} bytes`,
        { connection: "close" },
        repoLog,
        () => req.destroy(),
      );
      return;
    }
    fail(400, "INVALID_REQUEST", "Unable to read request body", undefined, repoLog);
    return;
  }

  // (5) JSON parse + Zod schema validation
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    fail(400, "INVALID_REQUEST", "Request body must be valid JSON", undefined, repoLog);
    return;
  }

  const validatedReq = GatewayRequestSchema.safeParse(parsedJson);
  if (!validatedReq.success) {
    const issueSummary = validatedReq.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .slice(0, 5)
      .join("; ");
    fail(
      400,
      "INVALID_REQUEST",
      `Request validation failed: ${issueSummary}`,
      undefined,
      repoLog,
    );
    return;
  }

  await ensureHydrated();

  const payload = validatedReq.data;
  const maxTokens = payload.maxTokens ?? 4096;
  const estimatedChars =
    (payload.systemPrefix?.length ?? 0) +
    payload.messages.reduce((sum, m) => sum + m.content.length, 0);
  // Conservative worst-case token density (2 chars/token) to prevent under-reservation.
  const estimatedInputTokens = Math.max(1, Math.ceil(estimatedChars / 2));
  const costFloorUsd = provider.estimateCostFloorUsd?.({
    agent: payload.agent,
    tier: payload.tier,
    metadata: payload.metadata,
  });

  // (6) Synchronous in-process budget reservation
  const reservation = budgetEnforcer.reserve({
    repository: caller.repository,
    runId: payload.runId,
    prNumber: payload.metadata?.prNumber,
    tier: payload.tier,
    maxBudgetUsd: payload.maxBudgetUsd,
    estimatedInputTokens,
    maxTokens,
    costFloorUsd,
    now: now(),
  });

  if (!reservation.ok) {
    const timestamp = now().toISOString();
    const receipt = buildSignedReceipt({
      requestId,
      runId: payload.runId,
      repository: caller.repository,
      tier: payload.tier,
      costUsd: 0,
      timestamp,
    });
    const ledgerRow = buildLedgerRow({
      timestamp,
      requestId,
      runId: payload.runId,
      repository: caller.repository,
      agent: payload.agent,
      tier: payload.tier,
      provider: config.provider,
      model: provider.resolveModel(payload.tier),
      status: "budget_exceeded",
    });
    await ledger.append(ledgerRow).catch(() => undefined);

    writeJsonResponse(
      res,
      402,
      {
        error: {
          code: "BUDGET_EXCEEDED",
          message: `Budget exceeded (${reservation.scope} cap)`,
        },
        budget: {
          scope: reservation.scope,
          spentUsd: reservation.spentUsd,
          pendingReservedUsd: reservation.pendingReservedUsd,
          limitUsd: reservation.limitUsd,
        },
        receipt,
      },
      { "x-request-id": requestId },
    );
    logHttpOutcome(402, {
      requestId,
      method,
      path: pathname,
      runId: payload.runId,
      repository: caller.repository,
      agent: payload.agent,
      tier: payload.tier,
      costUsd: 0,
      budgetScope: reservation.scope,
      errorCode: "BUDGET_EXCEEDED",
      latencyMs: Date.now() - reqStartMs,
    });
    return;
  }

  // (7) Outbound secret redaction before upstream dispatch
  let redactionCount = 0;
  let redactedSystemPrefix: string | undefined;
  if (payload.systemPrefix !== undefined) {
    const resPrefix = redactSecrets(payload.systemPrefix);
    redactedSystemPrefix = resPrefix.redacted;
    redactionCount += resPrefix.redactionCount;
  }

  const redactedMessages: GatewayMessage[] = payload.messages.map((msg) => {
    const cleaned = redactSecrets(msg.content);
    redactionCount += cleaned.redactionCount;
    return { role: msg.role, content: cleaned.redacted };
  });

  // (8) Upstream dispatch with narrow retry + authoritative billing + ledger append
  let billedCostUsd = 0;
  try {
    const completion = await withUpstreamRetry(
      (signal) =>
        provider.complete(
          {
            requestId,
            runId: payload.runId,
            agent: payload.agent,
            tier: payload.tier,
            maxTokens,
            systemPrefix: redactedSystemPrefix,
            messages: redactedMessages,
            metadata: payload.metadata,
          },
          signal,
        ),
      {
        maxRetries: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs,
        timeoutMs: config.upstreamTimeoutMs,
        provider: config.provider,
      },
    );

    const scrubbedOutput = redactSecrets(completion.content);
    redactionCount += scrubbedOutput.redactionCount;

    const costUsd =
      completion.costUsdOverride !== undefined
        ? roundUsd(completion.costUsdOverride)
        : calculateUsageCostUsd(payload.tier, completion.usage);
    billedCostUsd = costUsd;

    const timestamp = now().toISOString();
    const receipt = buildSignedReceipt({
      requestId,
      runId: payload.runId,
      repository: caller.repository,
      tier: payload.tier,
      costUsd,
      timestamp,
    });

    await ledger.append(
      buildLedgerRow({
        timestamp,
        requestId,
        runId: payload.runId,
        repository: caller.repository,
        agent: payload.agent,
        tier: payload.tier,
        provider: config.provider,
        model: completion.model,
        inputTokens: completion.usage.inputTokens,
        cachedInputTokens: completion.usage.cachedInputTokens,
        outputTokens: completion.usage.outputTokens,
        costUsd,
        redactionCount,
        status: "ok",
      }),
    );

    const responsePayload: GatewayResponseV1 = GatewayResponseSchema.parse({
      requestId,
      provider: config.provider,
      model: completion.model,
      content: scrubbedOutput.redacted,
      usage: completion.usage,
      costUsd,
      redactionCount,
      receipt,
    });

    writeJsonResponse(res, 200, responsePayload, {
      "x-request-id": requestId,
      "x-ratelimit-limit": String(rl.limit),
      "x-ratelimit-remaining": String(rl.remaining),
    });
    logHttpOutcome(200, {
      requestId,
      method,
      path: pathname,
      runId: payload.runId,
      repository: caller.repository,
      agent: payload.agent,
      tier: payload.tier,
      provider: config.provider,
      model: completion.model,
      costUsd,
      redactionCount,
      latencyMs: Date.now() - reqStartMs,
    });
  } catch (err) {
    const timestamp = now().toISOString();
    const classified = classifyUpstreamError(err);

    await ledger
      .append(
        buildLedgerRow({
          timestamp,
          requestId,
          runId: payload.runId,
          repository: caller.repository,
          agent: payload.agent,
          tier: payload.tier,
          provider: config.provider,
          model: provider.resolveModel(payload.tier),
          redactionCount,
          status: classified.ledgerStatus,
        }),
      )
      .catch(() => undefined);

    const errorBody: Record<string, unknown> = {
      error: {
        code: classified.errorCode,
        message: classified.errorMessage,
      },
    };
    if (classified.statusCode === 402) {
      errorBody.receipt = buildSignedReceipt({
        requestId,
        runId: payload.runId,
        repository: caller.repository,
        tier: payload.tier,
        costUsd: 0,
        timestamp,
      });
    }

    writeJsonResponse(res, classified.statusCode, errorBody, {
      "x-request-id": requestId,
    });
    logHttpOutcome(classified.statusCode, {
      requestId,
      method,
      path: pathname,
      runId: payload.runId,
      repository: caller.repository,
      agent: payload.agent,
      tier: payload.tier,
      provider: config.provider,
      costUsd: 0,
      redactionCount,
      errorCode: classified.errorCode,
      latencyMs: Date.now() - reqStartMs,
    });
  } finally {
    reservation.handle.release(billedCostUsd);
  }
}
