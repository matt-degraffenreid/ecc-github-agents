import crypto from "node:crypto";
import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JWTVerifyGetKey,
  type RemoteJWKSetOptions,
} from "jose";
import type { AuthMode, GatewayConfig } from "../config.js";

export type AuthErrorCode = "INVALID_TOKEN" | "FORBIDDEN_CALLER";

export class AuthError extends Error {
  readonly statusCode: 401 | 403;
  readonly code: AuthErrorCode;

  constructor(statusCode: 401 | 403, code: AuthErrorCode, message: string) {
    super(message);
    this.name = "AuthError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface AuthenticatedCaller {
  readonly authMode: AuthMode;
  readonly repository: string;
  readonly workflowRef?: string;
  readonly subject?: string;
}

export interface AuthRequestContext {
  readonly authorizationHeader?: string;
  readonly remoteAddress?: string;
}

export interface OidcVerifierOptions {
  readonly jwksGetKey?: JWTVerifyGetKey;
  readonly jwksOptions?: RemoteJWKSetOptions;
  readonly now?: () => Date;
}

const LOOPBACK_REMOTE_ADDRESSES = new Set([
  "127.0.0.1",
  "::1",
  "::ffff:127.0.0.1",
]);

function extractBearerToken(headerValue: string | undefined): string {
  if (typeof headerValue !== "string") {
    throw new AuthError(401, "INVALID_TOKEN", "Missing Authorization header");
  }
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!match || !match[1]) {
    throw new AuthError(
      401,
      "INVALID_TOKEN",
      "Authorization header must use Bearer scheme",
    );
  }
  return match[1];
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function constantTimeEquals(a: string, b: string): boolean {
  const digestA = sha256Buffer(a);
  const digestB = sha256Buffer(b);
  return crypto.timingSafeEqual(digestA, digestB);
}

function isWorkflowAllowed(
  workflowRef: string,
  allowlist: readonly string[],
): boolean {
  if (
    workflowRef.includes("..") ||
    workflowRef.includes("\\") ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(workflowRef)
  ) {
    return false;
  }

  const [workflowPath] = workflowRef.split("@");
  if (
    !workflowPath ||
    workflowPath.split("/").some((seg) => seg === "." || seg === "..")
  ) {
    return false;
  }

  for (const allowed of allowlist) {
    if (workflowRef === allowed) {
      return true;
    }
    if (allowed.endsWith("@") || allowed.endsWith("/")) {
      if (workflowRef.startsWith(allowed)) {
        return true;
      }
    } else if (!allowed.includes("@") && workflowRef.startsWith(`${allowed}@`)) {
      return true;
    }
  }
  return false;
}

/**
 * Authenticates incoming gateway requests in either production `oidc` (RS256 JWKS)
 * or local-only `dev-loopback` mode. Always executes before reading request bodies.
 */
export class OidcVerifier {
  private readonly config: GatewayConfig;
  private readonly allowedRepos: ReadonlySet<string>;
  private readonly jwks: JWTVerifyGetKey | undefined;
  private readonly now: () => Date;

  constructor(config: GatewayConfig, options: OidcVerifierOptions = {}) {
    this.config = config;
    this.allowedRepos = new Set(config.allowedRepos);
    this.now = options.now ?? (() => new Date());

    if (config.authMode === "oidc") {
      this.jwks =
        options.jwksGetKey ??
        createRemoteJWKSet(new URL(config.oidcJwksUrl), {
          timeoutDuration: 5000,
          ...options.jwksOptions,
        });
    }
  }

  async verify(context: AuthRequestContext): Promise<AuthenticatedCaller> {
    const token = extractBearerToken(context.authorizationHeader);

    if (this.config.authMode === "dev-loopback") {
      return this.verifyDevLoopback(token, context.remoteAddress);
    }

    return this.verifyOidcJwt(token);
  }

  private verifyDevLoopback(
    token: string,
    remoteAddress: string | undefined,
  ): AuthenticatedCaller {
    if (
      remoteAddress !== undefined &&
      !LOOPBACK_REMOTE_ADDRESSES.has(remoteAddress)
    ) {
      throw new AuthError(
        403,
        "FORBIDDEN_CALLER",
        "dev-loopback mode rejects non-loopback client addresses",
      );
    }

    const expectedToken = this.config.devToken;
    if (!expectedToken || !constantTimeEquals(token, expectedToken)) {
      throw new AuthError(401, "INVALID_TOKEN", "Invalid bearer token");
    }

    return {
      authMode: "dev-loopback",
      repository: this.config.allowedRepos[0] ?? "local/dev-loopback",
      subject: "dev-loopback",
    };
  }

  private async verifyOidcJwt(token: string): Promise<AuthenticatedCaller> {
    let header: ReturnType<typeof decodeProtectedHeader>;
    try {
      header = decodeProtectedHeader(token);
    } catch {
      throw new AuthError(401, "INVALID_TOKEN", "Malformed JWT header");
    }

    // Hardcode RS256 and explicitly reject alg: none or symmetric algorithms.
    if (header.alg !== "RS256") {
      throw new AuthError(
        401,
        "INVALID_TOKEN",
        "JWT algorithm must be RS256",
      );
    }

    if (!this.jwks) {
      throw new AuthError(401, "INVALID_TOKEN", "OIDC JWKS verifier uninitialized");
    }

    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, this.jwks, {
        algorithms: ["RS256"],
        issuer: this.config.oidcIssuer,
        audience: this.config.oidcAudience,
        clockTolerance: this.config.oidcClockToleranceSeconds,
        requiredClaims: ["exp", "nbf"],
        currentDate: this.now(),
      });
      payload = verified.payload as Record<string, unknown>;
    } catch {
      throw new AuthError(
        401,
        "INVALID_TOKEN",
        "JWT verification failed",
      );
    }

    if (
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      typeof payload.nbf !== "number" ||
      !Number.isFinite(payload.nbf)
    ) {
      throw new AuthError(
        401,
        "INVALID_TOKEN",
        "JWT missing mandatory numeric exp or nbf claims",
      );
    }

    const repository = payload.repository;
    if (
      typeof repository !== "string" ||
      repository.trim().length === 0 ||
      !this.allowedRepos.has(repository)
    ) {
      throw new AuthError(
        403,
        "FORBIDDEN_CALLER",
        "Caller repository is not allowlisted",
      );
    }

    const workflowRef =
      typeof payload.job_workflow_ref === "string"
        ? payload.job_workflow_ref
        : undefined;

    if (this.config.allowedWorkflows.length > 0) {
      if (
        !workflowRef ||
        !isWorkflowAllowed(workflowRef, this.config.allowedWorkflows)
      ) {
        throw new AuthError(
          403,
          "FORBIDDEN_CALLER",
          "Caller workflow reference is not allowlisted",
        );
      }
    }

    const subject = typeof payload.sub === "string" ? payload.sub : undefined;

    return {
      authMode: "oidc",
      repository,
      workflowRef,
      subject,
    };
  }
}
