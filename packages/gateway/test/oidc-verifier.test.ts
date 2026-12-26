import assert from "node:assert/strict";
import crypto from "node:crypto";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { exportJWK, SignJWT, type JWK } from "jose";
import {
  AuthError,
  loadGatewayConfig,
  OidcVerifier,
  type GatewayConfig,
} from "../dist/index.js";

describe("OidcVerifier with local loopback RS256 JWKS server", () => {
  let jwksServer: Server;
  let jwksUrl: string;
  let issuer: string;
  let privateKey: crypto.KeyObject;
  let otherPrivateKey: crypto.KeyObject;
  let publicJwk: JWK;

  before(async () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const otherPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    otherPrivateKey = otherPair.privateKey;

    publicJwk = await exportJWK(pair.publicKey);
    publicJwk.kid = "test-kid-1";
    publicJwk.alg = "RS256";
    publicJwk.use = "sig";

    jwksServer = http.createServer((req, res) => {
      if (req.url === "/.well-known/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      jwksServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = jwksServer.address() as AddressInfo;
    issuer = `http://127.0.0.1:${addr.port}`;
    jwksUrl = `${issuer}/.well-known/jwks`;
  });

  after(async () => {
    await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
  });

  function buildVerifier(
    overrides: Record<string, string | undefined> = {},
  ): OidcVerifier {
    const cfg: GatewayConfig = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_OIDC_ISSUER: issuer,
      GATEWAY_OIDC_JWKS_URL: jwksUrl,
      GATEWAY_OIDC_AUDIENCE: "ecc-llm-gateway",
      GATEWAY_ALLOWED_REPOS: "example-org/repo-a",
      GATEWAY_PROVIDER: "mock",
      ...overrides,
    });
    return new OidcVerifier(cfg);
  }

  async function signTestJwt(
    claims: Record<string, unknown>,
    options: {
      expOffsetSec?: number | null;
      nbfOffsetSec?: number | null;
      iss?: string;
      aud?: string;
      key?: crypto.KeyObject;
    } = {},
  ): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    let builder = new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-kid-1" })
      .setIssuer(options.iss ?? issuer)
      .setAudience(options.aud ?? "ecc-llm-gateway")
      .setSubject("repo:example-org/repo-a:ref:refs/heads/main");

    if (options.expOffsetSec !== null) {
      builder = builder.setExpirationTime(nowSec + (options.expOffsetSec ?? 300));
    }
    if (options.nbfOffsetSec !== null) {
      builder = builder.setNotBefore(nowSec + (options.nbfOffsetSec ?? -5));
    }
    return builder.sign(options.key ?? privateKey);
  }

  it("accepts valid RS256 JWT for allowlisted repo and workflow", async () => {
    const verifier = buildVerifier({
      GATEWAY_ALLOWED_WORKFLOWS:
        "example-org/repo-a/.github/workflows/plan.yml,example-org/repo-a/.github/workflows/shared/",
    });

    const jwt1 = await signTestJwt({
      repository: "example-org/repo-a",
      job_workflow_ref:
        "example-org/repo-a/.github/workflows/plan.yml@refs/heads/main",
    });
    const caller1 = await verifier.verify({
      authorizationHeader: `Bearer ${jwt1}`,
    });
    assert.equal(caller1.authMode, "oidc");
    assert.equal(caller1.repository, "example-org/repo-a");
    assert.equal(
      caller1.workflowRef,
      "example-org/repo-a/.github/workflows/plan.yml@refs/heads/main",
    );

    const jwt2 = await signTestJwt({
      repository: "example-org/repo-a",
      job_workflow_ref:
        "example-org/repo-a/.github/workflows/shared/review.yml@refs/heads/main",
    });
    const caller2 = await verifier.verify({
      authorizationHeader: `Bearer ${jwt2}`,
    });
    assert.equal(caller2.repository, "example-org/repo-a");
  });

  it("rejects alg: none, HS256, wrong signature, expired, future nbf, missing exp/nbf, wrong iss/aud with 401", async () => {
    const verifier = buildVerifier();

    for (const hdr of [undefined, "", "Basic abc123", "Bearer "]) {
      await assert.rejects(
        () => verifier.verify({ authorizationHeader: hdr }),
        (err: unknown) =>
          err instanceof AuthError &&
          err.statusCode === 401 &&
          err.code === "INVALID_TOKEN",
      );
    }

    const algNoneHeader = Buffer.from(
      JSON.stringify({ alg: "none", typ: "JWT" }),
    ).toString("base64url");
    const algNonePayload = Buffer.from(
      JSON.stringify({
        iss: issuer,
        aud: "ecc-llm-gateway",
        repository: "example-org/repo-a",
        exp: Math.floor(Date.now() / 1000) + 300,
        nbf: Math.floor(Date.now() / 1000) - 5,
      }),
    ).toString("base64url");
    const algNoneJwt = `${algNoneHeader}.${algNonePayload}.`;

    await assert.rejects(
      () => verifier.verify({ authorizationHeader: `Bearer ${algNoneJwt}` }),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 401 &&
        err.code === "INVALID_TOKEN",
    );

    const hsSecret = crypto.randomBytes(32);
    const hs256Jwt = await new SignJWT({ repository: "example-org/repo-a" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer)
      .setAudience("ecc-llm-gateway")
      .setExpirationTime("5m")
      .setNotBefore("0s")
      .sign(hsSecret);

    await assert.rejects(
      () => verifier.verify({ authorizationHeader: `Bearer ${hs256Jwt}` }),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 401 &&
        err.code === "INVALID_TOKEN",
    );

    const badTokens = [
      await signTestJwt({ repository: "example-org/repo-a" }, { key: otherPrivateKey }),
      await signTestJwt({ repository: "example-org/repo-a" }, { expOffsetSec: -120 }),
      await signTestJwt({ repository: "example-org/repo-a" }, { nbfOffsetSec: 120 }),
      await signTestJwt({ repository: "example-org/repo-a" }, { expOffsetSec: null }),
      await signTestJwt({ repository: "example-org/repo-a" }, { nbfOffsetSec: null }),
      await signTestJwt({ repository: "example-org/repo-a" }, { iss: "https://wrong.example.com" }),
      await signTestJwt({ repository: "example-org/repo-a" }, { aud: "wrong-audience" }),
      "not.a.jwt",
    ];

    for (const token of badTokens) {
      await assert.rejects(
        () => verifier.verify({ authorizationHeader: `Bearer ${token}` }),
        (err: unknown) =>
          err instanceof AuthError &&
          err.statusCode === 401 &&
          err.code === "INVALID_TOKEN",
      );
    }
  });

  it("rejects unlisted repo or disallowed workflow_ref boundary bypass with 403", async () => {
    const verifier = buildVerifier({
      GATEWAY_ALLOWED_WORKFLOWS: "example-org/repo-a/.github/workflows/plan.yml",
    });

    const unlistedRepoJwt = await signTestJwt({
      repository: "other-org/unlisted-repo",
      job_workflow_ref:
        "example-org/repo-a/.github/workflows/plan.yml@refs/heads/main",
    });
    await assert.rejects(
      () => verifier.verify({ authorizationHeader: `Bearer ${unlistedRepoJwt}` }),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 403 &&
        err.code === "FORBIDDEN_CALLER",
    );

    const spoofedWorkflowJwt = await signTestJwt({
      repository: "example-org/repo-a",
      job_workflow_ref:
        "example-org/repo-a/.github/workflows/plan.yml.evil@refs/heads/main",
    });
    await assert.rejects(
      () =>
        verifier.verify({ authorizationHeader: `Bearer ${spoofedWorkflowJwt}` }),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 403 &&
        err.code === "FORBIDDEN_CALLER",
    );

    const missingWorkflowJwt = await signTestJwt({
      repository: "example-org/repo-a",
    });
    await assert.rejects(
      () =>
        verifier.verify({ authorizationHeader: `Bearer ${missingWorkflowJwt}` }),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 403 &&
        err.code === "FORBIDDEN_CALLER",
    );
  });

  it("verifies dev-loopback constant-time token and rejects non-loopback remoteAddress", async () => {
    const devToken = crypto.randomBytes(24).toString("hex");
    const cfg = loadGatewayConfig({
      GATEWAY_HOST: "127.0.0.1",
      GATEWAY_PORT: "0",
      GATEWAY_AUTH_MODE: "dev-loopback",
      GATEWAY_DEV_TOKEN: devToken,
      GATEWAY_PROVIDER: "mock",
    });
    const verifier = new OidcVerifier(cfg);

    const caller = await verifier.verify({
      authorizationHeader: `Bearer ${devToken}`,
      remoteAddress: "127.0.0.1",
    });
    assert.equal(caller.authMode, "dev-loopback");
    assert.equal(caller.repository, "local/dev-loopback");

    await assert.rejects(
      () =>
        verifier.verify({
          authorizationHeader: `Bearer ${"x".repeat(48)}`,
          remoteAddress: "127.0.0.1",
        }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 401,
    );

    await assert.rejects(
      () =>
        verifier.verify({
          authorizationHeader: `Bearer ${devToken}`,
          remoteAddress: "203.0.113.10",
        }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 403,
    );
  });
});
