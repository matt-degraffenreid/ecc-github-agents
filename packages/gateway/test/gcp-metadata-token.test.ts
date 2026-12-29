import assert from "node:assert/strict";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";
import {
  DEFAULT_GCP_METADATA_TOKEN_URL,
  type FetchLike,
  GcpMetadataTokenProvider,
  ProviderHttpError,
} from "../dist/index.js";

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("GcpMetadataTokenProvider", () => {
  const openServers: Server[] = [];

  after(async () => {
    await Promise.all(
      openServers.map(
        (srv) => new Promise<void>((resolve) => srv.close(() => resolve())),
      ),
    );
  });

  async function startMetadataServer(
    handler: (
      req: http.IncomingMessage,
      res: http.ServerResponse,
    ) => void | Promise<void>,
  ): Promise<string> {
    const server = http.createServer((req, res) => {
      void Promise.resolve(handler(req, res));
    });
    openServers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}/computeMetadata/v1/instance/service-accounts/default/token`;
  }

  it("exposes canonical GCP metadata URL constant and enforces Metadata-Flavor: Google with cache reuse", async () => {
    assert.equal(
      DEFAULT_GCP_METADATA_TOKEN_URL,
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    );

    let requestCount = 0;
    const seenFlavors: Array<string | string[] | undefined> = [];
    const seenMethods: Array<string | undefined> = [];

    const metadataUrl = await startMetadataServer((req, res) => {
      requestCount += 1;
      seenMethods.push(req.method);
      seenFlavors.push(req.headers["metadata-flavor"]);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "meta-loopback-token-1",
          expires_in: 3600,
          token_type: "Bearer",
        }),
      );
    });

    const provider = new GcpMetadataTokenProvider({ metadataUrl });
    const t1 = await provider.getAccessToken();
    const t2 = await provider.getAccessToken();
    const t3 = await provider.getAccessToken();

    assert.equal(t1, "meta-loopback-token-1");
    assert.equal(t2, "meta-loopback-token-1");
    assert.equal(t3, "meta-loopback-token-1");
    assert.equal(requestCount, 1);
    assert.deepEqual(seenMethods, ["GET"]);
    assert.deepEqual(seenFlavors, ["Google"]);
  });

  it("refreshes 300s before expiry and clamps refresh buffer for short-TTL tokens (expires_in <= 300)", async () => {
    let currentMs = 1_000_000;
    let fetchCount = 0;

    const fetchStub: FetchLike = async (_input, init) => {
      fetchCount += 1;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("metadata-flavor"), "Google");
      return jsonResponse({
        access_token: `token-long-${fetchCount}`,
        expires_in: 3600,
      });
    };

    const longProvider = new GcpMetadataTokenProvider({
      metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
      fetchImpl: fetchStub,
      nowMs: () => currentMs,
    });

    assert.equal(await longProvider.getAccessToken(), "token-long-1");
    assert.equal(fetchCount, 1);

    // 1 ms before the 300s pre-expiry boundary (3_600_000 - 300_000 = 3_300_000) -> cache hit
    currentMs += 3_299_999;
    assert.equal(await longProvider.getAccessToken(), "token-long-1");
    assert.equal(fetchCount, 1);

    // Exactly at the 300s pre-expiry boundary -> refresh
    currentMs += 1;
    assert.equal(await longProvider.getAccessToken(), "token-long-2");
    assert.equal(fetchCount, 2);

    // Short-TTL clamping: expires_in=60 -> ttl=60_000 <= 300_000 -> buffer=30_000
    let shortMs = 5_000_000;
    let shortFetchCount = 0;
    const shortProvider = new GcpMetadataTokenProvider({
      metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
      nowMs: () => shortMs,
      fetchImpl: async () => {
        shortFetchCount += 1;
        return jsonResponse({
          access_token: `token-short-${shortFetchCount}`,
          expires_in: 60,
        });
      },
    });

    assert.equal(await shortProvider.getAccessToken(), "token-short-1");
    assert.equal(shortFetchCount, 1);

    shortMs += 29_999;
    assert.equal(await shortProvider.getAccessToken(), "token-short-1");
    assert.equal(shortFetchCount, 1);

    shortMs += 1;
    assert.equal(await shortProvider.getAccessToken(), "token-short-2");
    assert.equal(shortFetchCount, 2);

    // Boundary short-TTL: expires_in=300 -> buffer=150_000
    let boundaryMs = 9_000_000;
    let boundaryFetches = 0;
    const boundaryProvider = new GcpMetadataTokenProvider({
      metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
      nowMs: () => boundaryMs,
      fetchImpl: async () => {
        boundaryFetches += 1;
        return jsonResponse({
          access_token: `token-boundary-${boundaryFetches}`,
          expires_in: 300,
        });
      },
    });

    assert.equal(await boundaryProvider.getAccessToken(), "token-boundary-1");
    boundaryMs += 149_999;
    assert.equal(await boundaryProvider.getAccessToken(), "token-boundary-1");
    assert.equal(boundaryFetches, 1);
    boundaryMs += 1;
    assert.equal(await boundaryProvider.getAccessToken(), "token-boundary-2");
    assert.equal(boundaryFetches, 2);
  });

  it("coalesces >= 25 concurrent callers onto a single metadata GET (cold start and pre-expiry refresh)", async () => {
    let requestCount = 0;
    let currentToken = "coalesced-token-1";

    const metadataUrl = await startMetadataServer((req, res) => {
      requestCount += 1;
      assert.equal(req.headers["metadata-flavor"], "Google");
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: currentToken,
            expires_in: 3600,
          }),
        );
      }, 25);
    });

    let nowValue = 10_000;
    const provider = new GcpMetadataTokenProvider({
      metadataUrl,
      nowMs: () => nowValue,
    });

    const coldResults = await Promise.all(
      Array.from({ length: 30 }, () => provider.getAccessToken()),
    );
    assert.equal(requestCount, 1);
    for (const tok of coldResults) {
      assert.equal(tok, "coalesced-token-1");
    }

    // Advance into 300s pre-expiry window and fire 30 more concurrent requests
    nowValue += 3_300_001;
    currentToken = "coalesced-token-2";
    const refreshResults = await Promise.all(
      Array.from({ length: 30 }, () => provider.getAccessToken()),
    );
    assert.equal(requestCount, 2);
    for (const tok of refreshResults) {
      assert.equal(tok, "coalesced-token-2");
    }
  });

  it("isolates caller AbortSignal from shared fetch and sibling waiters", async () => {
    let fetchCount = 0;
    const gate = createDeferred<Response>();

    const provider = new GcpMetadataTokenProvider({
      metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
      fetchImpl: async (_input, init) => {
        fetchCount += 1;
        assert.equal(init?.signal?.aborted, false);
        return gate.promise;
      },
    });

    // Pre-aborted signal rejects without initiating a fetch
    const preAborted = new AbortController();
    preAborted.abort(new Error("caller-pre-aborted"));
    await assert.rejects(
      () => provider.getAccessToken(preAborted.signal),
      (err: unknown) => err instanceof Error && err.message === "caller-pre-aborted",
    );
    assert.equal(fetchCount, 0);

    // Launch 26 concurrent callers; abort caller 0 while shared fetch is in-flight
    const callerZero = new AbortController();
    const p0 = provider.getAccessToken(callerZero.signal);
    const siblings = Array.from({ length: 25 }, () => provider.getAccessToken());

    callerZero.abort(new Error("caller-0-cancelled"));
    await assert.rejects(
      () => p0,
      (err: unknown) => err instanceof Error && err.message === "caller-0-cancelled",
    );

    gate.resolve(
      jsonResponse({ access_token: "shared-sibling-token", expires_in: 3600 }),
    );
    const siblingTokens = await Promise.all(siblings);
    assert.equal(fetchCount, 1);
    for (const tok of siblingTokens) {
      assert.equal(tok, "shared-sibling-token");
    }
  });

  it("prevents racing pre-invalidation fetch from poisoning cache or clobbering post-invalidation refresh", async () => {
    const firstGate = createDeferred<Response>();
    const secondGate = createDeferred<Response>();
    let fetchCount = 0;

    const provider = new GcpMetadataTokenProvider({
      metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
      fetchImpl: async () => {
        fetchCount += 1;
        if (fetchCount === 1) {
          return firstGate.promise;
        }
        if (fetchCount === 2) {
          return secondGate.promise;
        }
        return jsonResponse({ access_token: "token-gen-3", expires_in: 3600 });
      },
    });

    const staleCallerPromise = provider.getAccessToken();
    assert.equal(fetchCount, 1);

    // Invalidate while fetch #1 is still in-flight
    provider.invalidate();

    // Post-invalidation caller must start fetch #2 immediately instead of waiting on fetch #1
    const freshCallerPromise = provider.getAccessToken();
    assert.equal(fetchCount, 2);

    // Resolve fetch #2 first, then let stale fetch #1 resolve with a stale token
    secondGate.resolve(
      jsonResponse({ access_token: "fresh-gen-2-token", expires_in: 3600 }),
    );
    assert.equal(await freshCallerPromise, "fresh-gen-2-token");

    firstGate.resolve(
      jsonResponse({ access_token: "stale-gen-1-token", expires_in: 3600 }),
    );
    await staleCallerPromise.catch(() => undefined);

    // Cache must hold fresh-gen-2-token, NOT stale-gen-1-token
    assert.equal(await provider.getAccessToken(), "fresh-gen-2-token");
    assert.equal(fetchCount, 2);

    // Also verify a stale fetch REJECTING after invalidate() does not poison a newer fetch
    provider.invalidate();
    const gate3 = createDeferred<Response>();
    const gate4 = createDeferred<Response>();
    let secondPhaseCount = 0;
    const provider2 = new GcpMetadataTokenProvider({
      metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
      fetchImpl: async () => {
        secondPhaseCount += 1;
        return secondPhaseCount === 1 ? gate3.promise : gate4.promise;
      },
    });

    const pStaleFail = provider2.getAccessToken();
    provider2.invalidate();
    const pFreshOk = provider2.getAccessToken();
    gate3.reject(new Error("stale network failure"));
    gate4.resolve(
      jsonResponse({ access_token: "post-fail-fresh-token", expires_in: 3600 }),
    );

    assert.equal(await pFreshOk, "post-fail-fresh-token");
    await pStaleFail.catch(() => undefined);
    assert.equal(await provider2.getAccessToken(), "post-fail-fresh-token");
    assert.equal(secondPhaseCount, 2);
  });

  it("fails closed with ProviderHttpError(502, retryable=false) on HTTP 500/404, bad payloads, network errors, and timeouts without leakage", async () => {
    const leakSentinel = "SENSITIVE_METADATA_SECRET_BODY_DO_NOT_LEAK";
    const badModes: Array<{
      label: string;
      run: () => Promise<Response>;
    }> = [
      {
        label: "http-500",
        run: async () => new Response(leakSentinel, { status: 500 }),
      },
      {
        label: "http-404",
        run: async () => new Response(leakSentinel, { status: 404 }),
      },
      {
        label: "invalid-json",
        run: async () => new Response(`{bad:${leakSentinel}`, { status: 200 }),
      },
      {
        label: "non-object-json",
        run: async () => new Response("[]", { status: 200 }),
      },
      {
        label: "missing-access-token",
        run: async () => jsonResponse({ expires_in: 3600 }),
      },
      {
        label: "empty-access-token",
        run: async () => jsonResponse({ access_token: "   ", expires_in: 3600 }),
      },
      {
        label: "zero-expires-in",
        run: async () =>
          jsonResponse({ access_token: "ok-tok", expires_in: 0 }),
      },
      {
        label: "negative-expires-in",
        run: async () =>
          jsonResponse({ access_token: "ok-tok", expires_in: -10 }),
      },
      {
        label: "fractional-expires-in",
        run: async () =>
          jsonResponse({ access_token: "ok-tok", expires_in: 12.5 }),
      },
      {
        label: "string-expires-in",
        run: async () =>
          jsonResponse({ access_token: "ok-tok", expires_in: "60" }),
      },
      {
        label: "network-error",
        run: async () => {
          throw new Error(`connect ECONNREFUSED ${leakSentinel}`);
        },
      },
      {
        label: "timeout-ignoring-signal",
        run: () =>
          new Promise<Response>(() => {
            // Intentionally never resolves and ignores init.signal to test fallback timer
          }),
      },
    ];

    for (const mode of badModes) {
      let shouldFail = true;
      const provider = new GcpMetadataTokenProvider({
        metadataUrl: DEFAULT_GCP_METADATA_TOKEN_URL,
        requestTimeoutMs: 30,
        fetchImpl: async () => {
          if (shouldFail) {
            return mode.run();
          }
          return jsonResponse({
            access_token: `recovered-${mode.label}`,
            expires_in: 3600,
          });
        },
      });

      await assert.rejects(
        () => provider.getAccessToken(),
        (err: unknown) => {
          assert.ok(
            err instanceof ProviderHttpError,
            `${mode.label}: expected ProviderHttpError`,
          );
          assert.equal(err.provider, "vertex-anthropic");
          assert.equal(err.statusCode, 502);
          assert.equal(err.retryable, false);
          assert.equal(
            err.message.includes(leakSentinel),
            false,
            `${mode.label}: error leaked sensitive body/message`,
          );
          return true;
        },
      );

      // Next healthy call must recover cleanly (inflightRefresh cleared, cache unpoisoned)
      shouldFail = false;
      assert.equal(
        await provider.getAccessToken(),
        `recovered-${mode.label}`,
      );
    }
  });
});
