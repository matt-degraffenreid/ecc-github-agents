import { ProviderHttpError, type FetchLike } from "./types.js";

export type VertexAuthMode = "static" | "metadata";

export const DEFAULT_GCP_METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

export interface GcpMetadataTokenResponse {
  readonly access_token: string;
  readonly expires_in: number;
  readonly token_type?: string;
}

export interface GcpAccessTokenProvider {
  getAccessToken(signal?: AbortSignal): Promise<string>;
  invalidate(): void;
}

export interface GcpMetadataTokenProviderOptions {
  readonly metadataUrl: string;
  readonly fetchImpl?: FetchLike;
  readonly nowMs?: () => number;
  readonly refreshBufferMs?: number;
  readonly requestTimeoutMs?: number;
}

interface CachedAccessToken {
  readonly accessToken: string;
  readonly refreshAtMs: number;
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error("Metadata token request aborted by caller");
  err.name = "AbortError";
  return err;
}

function awaitWithCallerSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      },
    );
  });
}

function isAbortOrTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  );
}

/**
 * Fetches and caches short-lived GCP OAuth2 access tokens from the GCE / Cloud
 * Run Metadata Server with single-flight coalescing, caller-signal isolation,
 * short-TTL buffer clamping, and generation-safe invalidation.
 */
export class GcpMetadataTokenProvider implements GcpAccessTokenProvider {
  private readonly metadataUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly nowMs: () => number;
  private readonly refreshBufferMs: number;
  private readonly requestTimeoutMs: number;

  private cachedToken: CachedAccessToken | null = null;
  private inflightRefresh: Promise<string> | null = null;
  private cacheGeneration = 0;

  constructor(options: GcpMetadataTokenProviderOptions) {
    this.metadataUrl = options.metadataUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.refreshBufferMs = Math.max(0, options.refreshBufferMs ?? 300_000);
    this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? 5_000);
  }

  invalidate(): void {
    this.cachedToken = null;
    this.inflightRefresh = null;
    this.cacheGeneration += 1;
  }

  async getAccessToken(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    if (
      this.cachedToken !== null &&
      this.nowMs() < this.cachedToken.refreshAtMs
    ) {
      return this.cachedToken.accessToken;
    }

    if (this.inflightRefresh === null) {
      const startGeneration = this.cacheGeneration;
      const currentPromise = this.fetchAndCacheToken(startGeneration).finally(
        () => {
          if (
            this.inflightRefresh === currentPromise &&
            this.cacheGeneration === startGeneration
          ) {
            this.inflightRefresh = null;
          }
        },
      );
      this.inflightRefresh = currentPromise;
    }

    return awaitWithCallerSignal(this.inflightRefresh, signal);
  }

  private async fetchAndCacheToken(startGeneration: number): Promise<string> {
    const requestStartMs = this.nowMs();
    const timeoutController = new AbortController();
    const platformTimeoutSignal = AbortSignal.timeout(this.requestTimeoutMs);
    const sharedFetchSignal = AbortSignal.any([
      platformTimeoutSignal,
      timeoutController.signal,
    ]);

    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      fallbackTimer = setTimeout(() => {
        const timeoutErr = new ProviderHttpError(
          "vertex-anthropic",
          502,
          "GCP metadata server request timed out",
          false,
        );
        timeoutController.abort(timeoutErr);
        reject(timeoutErr);
      }, this.requestTimeoutMs);
    });

    try {
      const tokenResponse = await Promise.race([
        this.executeMetadataGet(sharedFetchSignal),
        timeoutPromise,
      ]);

      const ttlMs = tokenResponse.expiresIn * 1000;
      const effectiveBufferMs =
        ttlMs <= this.refreshBufferMs
          ? Math.floor(ttlMs / 2)
          : this.refreshBufferMs;
      const refreshAtMs = requestStartMs + ttlMs - effectiveBufferMs;

      if (this.cacheGeneration === startGeneration) {
        this.cachedToken = {
          accessToken: tokenResponse.accessToken,
          refreshAtMs,
        };
      }

      return tokenResponse.accessToken;
    } finally {
      if (fallbackTimer !== undefined) {
        clearTimeout(fallbackTimer);
      }
    }
  }

  private async executeMetadataGet(
    signal: AbortSignal,
  ): Promise<{ readonly accessToken: string; readonly expiresIn: number }> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.metadataUrl, {
        method: "GET",
        headers: {
          "Metadata-Flavor": "Google",
        },
        signal,
      });
    } catch (err) {
      if (err instanceof ProviderHttpError) {
        throw err;
      }
      if (isAbortOrTimeoutError(err)) {
        throw new ProviderHttpError(
          "vertex-anthropic",
          502,
          "GCP metadata server request timed out",
          false,
        );
      }
      throw new ProviderHttpError(
        "vertex-anthropic",
        502,
        "Failed to reach GCP metadata server",
        false,
      );
    }

    if (!response.ok) {
      if (typeof response.text === "function") {
        await response.text().catch(() => "");
      }
      throw new ProviderHttpError(
        "vertex-anthropic",
        502,
        `GCP metadata server returned HTTP ${response.status}`,
        false,
      );
    }

    let parsed: unknown;
    try {
      if (typeof response.text === "function") {
        const rawText = await response.text();
        parsed = JSON.parse(rawText);
      } else {
        parsed = await response.json();
      }
    } catch (err) {
      if (isAbortOrTimeoutError(err)) {
        throw new ProviderHttpError(
          "vertex-anthropic",
          502,
          "GCP metadata server request timed out",
          false,
        );
      }
      throw new ProviderHttpError(
        "vertex-anthropic",
        502,
        "GCP metadata server returned invalid JSON",
        false,
      );
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new ProviderHttpError(
        "vertex-anthropic",
        502,
        "GCP metadata server returned invalid JSON",
        false,
      );
    }

    const record = parsed as Record<string, unknown>;
    const rawAccessToken = record.access_token;
    if (typeof rawAccessToken !== "string" || rawAccessToken.trim().length === 0) {
      throw new ProviderHttpError(
        "vertex-anthropic",
        502,
        "GCP metadata server response missing access_token",
        false,
      );
    }

    const rawExpiresIn = record.expires_in;
    if (
      typeof rawExpiresIn !== "number" ||
      !Number.isFinite(rawExpiresIn) ||
      !Number.isInteger(rawExpiresIn) ||
      rawExpiresIn < 1
    ) {
      throw new ProviderHttpError(
        "vertex-anthropic",
        502,
        "GCP metadata server response contained invalid expires_in",
        false,
      );
    }

    return {
      accessToken: rawAccessToken.trim(),
      expiresIn: rawExpiresIn,
    };
  }
}
