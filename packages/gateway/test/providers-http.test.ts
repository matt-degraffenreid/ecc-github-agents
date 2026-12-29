import assert from "node:assert/strict";
import crypto from "node:crypto";
import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  createProviderAdapter,
  InvalidUpstreamResponseError,
  loadGatewayConfig,
  ProviderHttpError,
  type ProviderCompletionInput,
  VertexAnthropicProviderAdapter,
} from "../dist/index.js";

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

describe("HTTP provider adapters (Anthropic, OpenAI-compatible, Vertex, Bedrock)", () => {
  let stubServer: Server;
  let baseUrl: string;
  let nextHandler: (
    req: CapturedRequest,
    res: ServerResponse,
  ) => void = (_req, res) => {
    res.writeHead(500);
    res.end("unconfigured");
  };
  let captured: CapturedRequest[] = [];

  before(async () => {
    stubServer = http.createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const entry: CapturedRequest = {
          method: req.method ?? "GET",
          url: req.url ?? "/",
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        captured.push(entry);
        nextHandler(entry, res);
      });
    });

    await new Promise<void>((resolve) => {
      stubServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = stubServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  });

  const sampleInput: ProviderCompletionInput = {
    requestId: "req_test_1",
    runId: "run_1",
    agent: "code-reviewer",
    tier: "standard",
    maxTokens: 1024,
    systemPrefix: "Stable system prefix",
    messages: [
      { role: "system", content: "Extra system guidance" },
      { role: "user", content: "Inspect diff" },
    ],
    metadata: { dimension: "security", prNumber: 7 },
  };

  it("formats Anthropic request with ephemeral cache_control and parses usage", async () => {
    captured = [];
    nextHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "claude-sonnet-4-5-20250929",
          content: [{ type: "text", text: "No issues found." }],
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 3000,
            cache_creation_input_tokens: 200,
            output_tokens: 450,
          },
        }),
      );
    };

    const cfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: ["test", "key", "12345"].join("-"),
      ANTHROPIC_BASE_URL: baseUrl,
    });
    const adapter = createProviderAdapter(cfg);
    assert.equal(adapter.isReady(), true);

    const out = await adapter.complete(sampleInput, new AbortController().signal);
    assert.equal(out.content, "No issues found.");
    assert.equal(out.usage.inputTokens, 4200);
    assert.equal(out.usage.cachedInputTokens, 3000);
    assert.equal(out.usage.outputTokens, 450);

    assert.equal(captured.length, 1);
    const req = captured[0]!;
    assert.equal(req.url, "/v1/messages");
    assert.equal(req.headers["x-api-key"], "test-key-12345");
    assert.equal(req.headers["anthropic-version"], "2023-06-01");
    const parsedBody = JSON.parse(req.body) as {
      system: Array<{ text: string; cache_control?: { type: string } }>;
      messages: Array<{ role: string; content: string }>;
    };
    assert.deepEqual(parsedBody.system[0]?.cache_control, {
      type: "ephemeral",
    });
    assert.equal(parsedBody.system.length, 2);
    assert.equal(parsedBody.messages.length, 1);

    // Caching disabled omits cache_control
    const noCacheCfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: ["test", "key", "12345"].join("-"),
      ANTHROPIC_BASE_URL: baseUrl,
      GATEWAY_PROMPT_CACHE_ENABLED: "false",
    });
    const noCacheAdapter = createProviderAdapter(noCacheCfg);
    await noCacheAdapter.complete(
      {
        ...sampleInput,
        messages: [{ role: "system", content: "only system" }],
      },
      new AbortController().signal,
    );
    const body2 = JSON.parse(captured[1]!.body) as {
      system: Array<{ cache_control?: unknown }>;
      messages: Array<{ role: string }>;
    };
    assert.equal(body2.system[0]?.cache_control, undefined);
    assert.equal(body2.messages[0]?.role, "user");
  });

  it("fails closed with InvalidUpstreamResponseError on malformed Anthropic responses", async () => {
    const cfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "test-key",
      ANTHROPIC_BASE_URL: baseUrl,
    });
    const adapter = createProviderAdapter(cfg);

    const badPayloads = [
      "{not-json",
      "[]",
      JSON.stringify({ content: [], usage: { input_tokens: 1, output_tokens: 1 } }),
      JSON.stringify({ content: [{ type: "image" }], usage: { input_tokens: 1, output_tokens: 1 } }),
      JSON.stringify({ content: [{ type: "text", text: "ok" }] }),
      JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: -1, output_tokens: 1 } }),
    ];

    for (const payload of badPayloads) {
      nextHandler = (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(payload);
      };
      await assert.rejects(
        () => adapter.complete(sampleInput, new AbortController().signal),
        (err: unknown) => err instanceof InvalidUpstreamResponseError,
      );
    }

    nextHandler = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "bad_request" }));
    };
    await assert.rejects(
      () => adapter.complete(sampleInput, new AbortController().signal),
      (err: unknown) =>
        err instanceof ProviderHttpError &&
        err.statusCode === 400 &&
        err.retryable === false,
    );
  });

  it("formats OpenAI-compatible requests and parses usage + cached tokens", async () => {
    captured = [];
    nextHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "gpt-4o",
          choices: [{ message: { role: "assistant", content: "LGTM" } }],
          usage: {
            prompt_tokens: 500,
            completion_tokens: 120,
            prompt_tokens_details: { cached_tokens: 200 },
          },
        }),
      );
    };

    const cfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "openai-compatible",
      OPENAI_COMPATIBLE_API_KEY: "test-oai-key",
      OPENAI_COMPATIBLE_BASE_URL: `${baseUrl}/v1`,
    });
    const adapter = createProviderAdapter(cfg);
    assert.equal(adapter.isReady(), true);

    const out = await adapter.complete(sampleInput, new AbortController().signal);
    assert.equal(out.content, "LGTM");
    assert.equal(out.usage.inputTokens, 500);
    assert.equal(out.usage.cachedInputTokens, 200);
    assert.equal(out.usage.outputTokens, 120);
    assert.equal(captured[0]?.url, "/v1/chat/completions");
    assert.equal(captured[0]?.headers.authorization, "Bearer test-oai-key");

    for (const bad of [
      "{bad-json",
      "[]",
      JSON.stringify({ choices: [] }),
      JSON.stringify({ choices: [{ message: {} }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      JSON.stringify({ choices: [{ message: { content: "hi" } }] }),
      JSON.stringify({
        choices: [{ message: { content: "hi" } }],
        usage: { prompt_tokens: 5, completion_tokens: 1, prompt_tokens_details: { cached_tokens: -1 } },
      }),
    ]) {
      nextHandler = (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(bad);
      };
      await assert.rejects(
        () => adapter.complete(sampleInput, new AbortController().signal),
        (err: unknown) => err instanceof InvalidUpstreamResponseError,
      );
    }

    nextHandler = (_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
    };
    await assert.rejects(
      () => adapter.complete(sampleInput, new AbortController().signal),
      (err: unknown) =>
        err instanceof ProviderHttpError &&
        err.statusCode === 401 &&
        err.retryable === false,
    );
  });

  it("formats Vertex Anthropic rawPredict request with ephemeral cache_control", async () => {
    captured = [];
    nextHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          content: [{ type: "text", text: "Vertex OK" }],
          usage: { input_tokens: 300, output_tokens: 80 },
        }),
      );
    };

    const cfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "vertex-anthropic",
      VERTEX_PROJECT_ID: "demo-project",
      VERTEX_ACCESS_TOKEN: "test-vertex-token",
      VERTEX_REGION: "us-east5",
      VERTEX_BASE_URL: baseUrl,
    });
    const adapter = createProviderAdapter(cfg);
    assert.equal(adapter.isReady(), true);

    const out = await adapter.complete(sampleInput, new AbortController().signal);
    assert.equal(out.content, "Vertex OK");
    assert.equal(out.usage.inputTokens, 300);
    assert.match(
      captured[0]!.url,
      /^\/v1\/projects\/demo-project\/locations\/us-east5\/publishers\/anthropic\/models\/.*:rawPredict$/,
    );
    assert.equal(captured[0]?.headers.authorization, "Bearer test-vertex-token");
    const parsedBody = JSON.parse(captured[0]!.body) as {
      anthropic_version: string;
      system: Array<{ cache_control?: { type: string } }>;
    };
    assert.equal(parsedBody.anthropic_version, "vertex-2023-10-16");
    assert.deepEqual(parsedBody.system[0]?.cache_control, {
      type: "ephemeral",
    });

    nextHandler = (_req, res) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end("upstream error");
    };
    await assert.rejects(
      () => adapter.complete(sampleInput, new AbortController().signal),
      (err: unknown) =>
        err instanceof ProviderHttpError &&
        err.statusCode === 502 &&
        err.retryable === true,
    );
  });

  it("formats Bedrock Anthropic requests with both Bearer token and AWS SigV4", async () => {
    captured = [];
    nextHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          content: [{ type: "text", text: "Bedrock OK" }],
          usage: { input_tokens: 250, output_tokens: 90 },
        }),
      );
    };

    const bearerCfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "bedrock-anthropic",
      AWS_BEARER_TOKEN_BEDROCK: "test-bedrock-bearer",
      AWS_REGION: "us-east-1",
      BEDROCK_BASE_URL: baseUrl,
    });
    const bearerAdapter = createProviderAdapter(bearerCfg);
    const out1 = await bearerAdapter.complete(
      sampleInput,
      new AbortController().signal,
    );
    assert.equal(out1.content, "Bedrock OK");
    assert.equal(
      captured[0]?.headers.authorization,
      "Bearer test-bedrock-bearer",
    );

    const sigv4Cfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "bedrock-anthropic",
      AWS_ACCESS_KEY_ID: "TESTACCESSKEYID",
      AWS_SECRET_ACCESS_KEY: "test-secret-access-key",
      AWS_SESSION_TOKEN: "test-session-token",
      AWS_REGION: "us-west-2",
      BEDROCK_BASE_URL: baseUrl,
    });
    const sigv4Adapter = createProviderAdapter(sigv4Cfg);
    const out2 = await sigv4Adapter.complete(
      sampleInput,
      new AbortController().signal,
    );
    assert.equal(out2.content, "Bedrock OK");
    const sigReq = captured[1]!;
    // HTTP request URL is single-encoded (%3A), while SigV4 CanonicalURI double-encodes (%253A)
    assert.equal(
      sigReq.url,
      "/model/anthropic.claude-sonnet-4-5-20250929-v1%3A0/invoke",
    );
    const authHdr = String(sigReq.headers.authorization ?? "");
    const sigMatch = /Signature=([0-9a-f]{64})$/.exec(authHdr);
    assert.ok(sigMatch, `Expected 64-hex SigV4 signature in ${authHdr}`);
    const amzDate = String(sigReq.headers["x-amz-date"] ?? "");
    const payloadHash = String(sigReq.headers["x-amz-content-sha256"] ?? "");
    const dateStamp = amzDate.slice(0, 8);
    const expectedCanonicalUri =
      "/model/anthropic.claude-sonnet-4-5-20250929-v1%253A0/invoke";
    const expectedCanonicalHeaders = [
      `content-type:application/json`,
      `host:${new URL(baseUrl).host}`,
      `x-amz-content-sha256:${payloadHash}`,
      `x-amz-date:${amzDate}`,
      `x-amz-security-token:test-session-token`,
    ].join("\n") + "\n";
    const expectedSignedHeaders =
      "content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token";
    const expectedCanonicalReq = [
      "POST",
      expectedCanonicalUri,
      "",
      expectedCanonicalHeaders,
      expectedSignedHeaders,
      payloadHash,
    ].join("\n");
    const credScope = `${dateStamp}/us-west-2/bedrock/aws4_request`;
    const expectedStringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credScope,
      crypto.createHash("sha256").update(expectedCanonicalReq, "utf8").digest("hex"),
    ].join("\n");
    const hmac = (k: Buffer | string, d: string) =>
      crypto.createHmac("sha256", k).update(d, "utf8").digest();
    const kSigning = hmac(
      hmac(hmac(hmac("AWS4test-secret-access-key", dateStamp), "us-west-2"), "bedrock"),
      "aws4_request",
    );
    const expectedSig = crypto
      .createHmac("sha256", kSigning)
      .update(expectedStringToSign, "utf8")
      .digest("hex");
    assert.equal(sigMatch[1], expectedSig);
    assert.equal(sigv4Adapter.isReady(), true);

    nextHandler = (_req, res) => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end("throttled");
    };
    await assert.rejects(
      () => sigv4Adapter.complete(sampleInput, new AbortController().signal),
      (err: unknown) =>
        err instanceof ProviderHttpError &&
        err.statusCode === 429 &&
        err.retryable === true,
    );
  });

  it("supports VertexAnthropicProviderAdapter in metadata mode with VERTEX_REGION=global, token caching, 401 single-retry, and fail-closed persistent 401", async () => {
    // Verify VERTEX_REGION=global resolves to https://aiplatform.googleapis.com when VERTEX_BASE_URL is unset
    const globalDefaultsCfg = loadGatewayConfig({
      GATEWAY_AUTH_MODE: "oidc",
      GATEWAY_ALLOWED_REPOS: "example-org/repo",
      GATEWAY_PROVIDER: "vertex-anthropic",
      VERTEX_AUTH_MODE: "metadata",
      VERTEX_PROJECT_ID: "demo-global-project",
      VERTEX_REGION: "global",
    });
    assert.equal(
      globalDefaultsCfg.vertexBaseUrl,
      "https://aiplatform.googleapis.com",
    );
    const defaultAdapter = new VertexAnthropicProviderAdapter(globalDefaultsCfg);
    assert.equal(defaultAdapter.isReady(), true);

    let metadataCalls = 0;
    const metadataFlavors: Array<string | string[] | undefined> = [];
    let metadataTokenIndex = 0;
    const metadataServer = http.createServer((req, res) => {
      metadataCalls += 1;
      metadataFlavors.push(req.headers["metadata-flavor"]);
      metadataTokenIndex += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: `meta-vtx-token-${metadataTokenIndex}`,
          expires_in: 3600,
          token_type: "Bearer",
        }),
      );
    });
    await new Promise<void>((resolve) => {
      metadataServer.listen(0, "127.0.0.1", () => resolve());
    });
    const metaAddr = metadataServer.address() as AddressInfo;
    const metadataUrl = `http://127.0.0.1:${metaAddr.port}/computeMetadata/v1/instance/service-accounts/default/token`;

    try {
      const cfg = loadGatewayConfig({
        GATEWAY_AUTH_MODE: "oidc",
        GATEWAY_ALLOWED_REPOS: "example-org/repo",
        GATEWAY_PROVIDER: "vertex-anthropic",
        VERTEX_AUTH_MODE: "metadata",
        VERTEX_PROJECT_ID: "demo-global-project",
        VERTEX_REGION: "global",
        VERTEX_BASE_URL: baseUrl,
        VERTEX_METADATA_URL: metadataUrl,
      });

      const adapter = createProviderAdapter(cfg);
      assert.equal(adapter.isReady(), true);

      // 1. Two sequential completions share cached metadata token (1 metadata GET, 2 Vertex POSTs)
      captured = [];
      nextHandler = (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            content: [{ type: "text", text: "Vertex Global OK" }],
            usage: { input_tokens: 150, output_tokens: 40 },
          }),
        );
      };

      const out1 = await adapter.complete(
        sampleInput,
        new AbortController().signal,
      );
      const out2 = await adapter.complete(
        sampleInput,
        new AbortController().signal,
      );
      assert.equal(out1.content, "Vertex Global OK");
      assert.equal(out2.content, "Vertex Global OK");
      assert.equal(metadataCalls, 1);
      assert.deepEqual(metadataFlavors, ["Google"]);
      assert.equal(captured.length, 2);
      assert.match(
        captured[0]!.url,
        /^\/v1\/projects\/demo-global-project\/locations\/global\/publishers\/anthropic\/models\/.*:rawPredict$/,
      );
      assert.equal(
        captured[0]?.headers.authorization,
        "Bearer meta-vtx-token-1",
      );
      assert.equal(
        captured[1]?.headers.authorization,
        "Bearer meta-vtx-token-1",
      );

      // 2. Upstream HTTP 401 triggers single invalidate() + refresh + replay -> 200 OK (EC-05)
      captured = [];
      let vertexAttempt = 0;
      nextHandler = (_req, res) => {
        vertexAttempt += 1;
        if (vertexAttempt === 1) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "token_revoked" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            content: [{ type: "text", text: "Recovered After 401" }],
            usage: { input_tokens: 200, output_tokens: 60 },
          }),
        );
      };

      const recovered = await adapter.complete(
        sampleInput,
        new AbortController().signal,
      );
      assert.equal(recovered.content, "Recovered After 401");
      assert.equal(metadataCalls, 2);
      assert.equal(captured.length, 2);
      assert.equal(
        captured[0]?.headers.authorization,
        "Bearer meta-vtx-token-1",
      );
      assert.equal(
        captured[1]?.headers.authorization,
        "Bearer meta-vtx-token-2",
      );

      // 3. Persistent 401 fails closed after single retry (strictly 2 Vertex attempts, 0 infinite loops)
      captured = [];
      nextHandler = (_req, res) => {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "still_unauthorized" }));
      };

      await assert.rejects(
        () => adapter.complete(sampleInput, new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderHttpError &&
          err.provider === "vertex-anthropic" &&
          err.statusCode === 401 &&
          err.retryable === false,
      );
      assert.equal(metadataCalls, 3);
      assert.equal(captured.length, 2);
      assert.equal(
        captured[0]?.headers.authorization,
        "Bearer meta-vtx-token-2",
      );
      assert.equal(
        captured[1]?.headers.authorization,
        "Bearer meta-vtx-token-3",
      );
    } finally {
      await new Promise<void>((resolve) =>
        metadataServer.close(() => resolve()),
      );
    }
  });
});
