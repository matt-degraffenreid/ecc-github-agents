import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportJWK, SignJWT } from "jose";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../../..");
export const CLI_BIN = path.join(REPO_ROOT, "packages/cli/dist/bin/ecc-ci.js");
export const GATEWAY_BIN = path.join(
  REPO_ROOT,
  "packages/gateway/dist/index.js",
);

export function assertDistBuilt() {
  const missing = [];
  if (!fs.existsSync(CLI_BIN)) {
    missing.push(CLI_BIN);
  }
  if (!fs.existsSync(GATEWAY_BIN)) {
    missing.push(GATEWAY_BIN);
  }
  if (missing.length > 0) {
    throw new Error(
      `BUILD_REQUIRED: compiled dist binaries are missing (${missing.join(", ")}). Run "npm run build" before E2E tests.`,
    );
  }
}

export function getE2eTimeoutMs() {
  const raw = (process.env.ECC_E2E_TIMEOUT_MS ?? "").trim();
  if (raw.length === 0) {
    return 15_000;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 5_000 || parsed > 120_000) {
    return 15_000;
  }
  return parsed;
}

export function makeSyntheticGitHubToken() {
  return ["ghp", "_", "A".repeat(36)].join("");
}

export function makeSyntheticAnthropicKey() {
  return ["sk", "-ant-", "B".repeat(28)].join("");
}

export function makeSkipDirective(kind = "it") {
  return `${kind}.sk` + `ip(`;
}

export function createTempDir(prefix = "ecc-e2e-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDirSafe(dirPath) {
  if (!dirPath) {
    return;
  }
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup
  }
}

export function runGit(repoDir, args) {
  const res = spawnSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
    {
      cwd: repoDir,
      shell: false,
      encoding: "utf8",
      timeout: getE2eTimeoutMs(),
    },
  );
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${res.status}): ${res.stderr}`,
    );
  }
  return res.stdout.trim();
}

export function createTempGitRepo(initialFiles = {}, prefix = "ecc-e2e-repo-") {
  const dir = createTempDir(prefix);
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.name", "ECC E2E"]);
  runGit(dir, ["config", "user.email", "e2e@example.com"]);
  runGit(dir, ["config", "commit.gpgsign", "false"]);

  for (const [relPath, content] of Object.entries(initialFiles)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  runGit(dir, ["add", "-A"]);
  runGit(dir, ["commit", "-m", "chore: initial e2e fixture"]);
  const baseSha = runGit(dir, ["rev-parse", "HEAD"]);

  return {
    dir,
    baseSha,
    cleanup: () => removeDirSafe(dir),
  };
}

export async function startLocalOidcServer(options = {}) {
  const kid = options.kid ?? "ecc-e2e-rs256-1";
  const defaultRepo = options.defaultRepo ?? "example/e2e-repo";
  const defaultWorkflowRef =
    options.defaultWorkflowRef ??
    "example/e2e-repo/.github/workflows/ci.yml@refs/heads/main";
  const defaultAudience = options.defaultAudience ?? "ecc-llm-gateway";
  const requestToken = options.requestToken ?? `req_${crypto.randomBytes(16).toString("hex")}`;

  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const pubJwk = await exportJWK(publicKey);
  const jwksPayload = JSON.stringify({
    keys: [{ ...pubJwk, kid, alg: "RS256", use: "sig" }],
  });

  let issuer = "";
  let defaultClaims = {
    repository: defaultRepo,
    job_workflow_ref: defaultWorkflowRef,
  };

  const signToken = async (claimsOverrides = {}, opts = {}) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const expOffset = opts.expOffsetSeconds ?? 300;
    const nbfOffset = opts.nbfOffsetSeconds ?? -10;
    const mergedClaims = {
      sub: `repo:${claimsOverrides.repository ?? defaultClaims.repository}:ref:refs/heads/main`,
      repository: defaultClaims.repository,
      job_workflow_ref: defaultClaims.job_workflow_ref,
      ...claimsOverrides,
    };

    const builder = new SignJWT(mergedClaims)
      .setProtectedHeader({ alg: "RS256", kid })
      .setIssuer(opts.issuer ?? issuer)
      .setAudience(opts.audience ?? defaultAudience)
      .setIssuedAt(nowSec);

    if (opts.omitNbf !== true) {
      builder.setNotBefore(nowSec + nbfOffset);
    }
    if (opts.omitExp !== true) {
      builder.setExpirationTime(nowSec + expOffset);
    }
    return builder.sign(privateKey);
  };

  const signAlgNoneToken = (claimsOverrides = {}) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: "none", typ: "JWT" }),
      "utf8",
    ).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        iss: issuer,
        aud: defaultAudience,
        iat: nowSec,
        nbf: nowSec - 10,
        exp: nowSec + 300,
        sub: `repo:${defaultClaims.repository}:ref:refs/heads/main`,
        repository: defaultClaims.repository,
        job_workflow_ref: defaultClaims.job_workflow_ref,
        ...claimsOverrides,
      }),
      "utf8",
    ).toString("base64url");
    return `${header}.${payload}.`;
  };

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && reqUrl.pathname === "/.well-known/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(jwksPayload);
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/oidc-token") {
      if (req.headers.authorization !== `Bearer ${requestToken}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const audience = reqUrl.searchParams.get("audience") ?? defaultAudience;
      void signToken({}, { audience })
        .then((token) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ value: token }));
        })
        .catch(() => {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "sign_failed" }));
        });
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind local OIDC server on 127.0.0.1:0");
  }

  issuer = `http://127.0.0.1:${addr.port}`;
  const jwksUrl = `${issuer}/.well-known/jwks`;
  const requestUrl = `${issuer}/oidc-token`;

  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });

  return {
    host: "127.0.0.1",
    port: addr.port,
    issuer,
    jwksUrl,
    requestUrl,
    requestToken,
    setDefaultClaims: (next) => {
      defaultClaims = { ...defaultClaims, ...next };
    },
    signToken,
    signAlgNoneToken,
    close,
  };
}

async function pollHealthz(baseUrl, deadlineMs = 5_000) {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    try {
      const res = await fetch(`${baseUrl}/healthz`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (res.status === 200) {
        return;
      }
    } catch {
      // Retry until deadline
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Gateway /healthz did not return 200 within ${deadlineMs}ms`);
}

export async function startGatewayProcess(options = {}) {
  assertDistBuilt();

  const workDir = createTempDir("ecc-e2e-gw-");
  const ledgerPath =
    options.ledgerPath ?? path.join(workDir, "ledger", "usage.jsonl");
  const capturePath =
    options.capturePath ??
    (options.enableCapture ? path.join(workDir, "capture.jsonl") : undefined);

  let scenarioPath = options.scenarioPath;
  if (options.scenario !== undefined) {
    scenarioPath = path.join(workDir, "mock-scenario.json");
    fs.writeFileSync(
      scenarioPath,
      JSON.stringify(options.scenario, null, 2),
      "utf8",
    );
  }

  const childEnv = {
    ...process.env,
    GATEWAY_HOST: "127.0.0.1",
    GATEWAY_PORT: "0",
    GATEWAY_PROVIDER: options.provider ?? "mock",
    GATEWAY_AUTH_MODE: options.authMode ?? "oidc",
    GATEWAY_LEDGER_PATH: ledgerPath,
    ...(options.oidc
      ? {
          GATEWAY_OIDC_ISSUER: options.oidc.issuer,
          GATEWAY_OIDC_JWKS_URL: options.oidc.jwksUrl,
          GATEWAY_OIDC_AUDIENCE: options.audience ?? "ecc-llm-gateway",
        }
      : {}),
    ...(options.allowedRepos !== undefined
      ? { GATEWAY_ALLOWED_REPOS: options.allowedRepos }
      : options.authMode === "dev-loopback"
        ? {}
        : { GATEWAY_ALLOWED_REPOS: "example/e2e-repo" }),
    ...(options.allowedWorkflows !== undefined
      ? { GATEWAY_ALLOWED_WORKFLOWS: options.allowedWorkflows }
      : {}),
    ...(options.dailyUsdCap !== undefined
      ? { GATEWAY_DAILY_USD_CAP: String(options.dailyUsdCap) }
      : {}),
    ...(options.prUsdCap !== undefined
      ? { GATEWAY_PR_USD_CAP: String(options.prUsdCap) }
      : {}),
    ...(options.maxStepUsd !== undefined
      ? { GATEWAY_MAX_STEP_USD: String(options.maxStepUsd) }
      : {}),
    ...(scenarioPath ? { ECC_MOCK_SCENARIO: scenarioPath } : {}),
    ...(capturePath ? { ECC_MOCK_CAPTURE_PATH: capturePath } : {}),
    ...(options.env ?? {}),
  };

  delete childEnv.NODE_TEST_CONTEXT;

  const child = spawn(process.execPath, [GATEWAY_BIN], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let listeningEvent = null;

  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
          resolve();
        }, 2_000);
        killTimer.unref();
        child.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
    removeDirSafe(workDir);
  };

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Gateway startup timed out. stdout=${stdout} stderr=${stderr}`,
          ),
        );
      }, 6_000);
      timer.unref();

      let lineBuf = "";
      child.stdout.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stdout += text;
        lineBuf += text;
        const lines = lineBuf.split("\n");
        lineBuf = lines.pop() ?? "";
        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          try {
            const obj = JSON.parse(trimmed);
            if (
              obj &&
              obj.event === "gateway_listening" &&
              typeof obj.port === "number"
            ) {
              listeningEvent = obj;
              clearTimeout(timer);
              resolve();
            }
          } catch {
            // Non-JSON line
          }
        }
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });

      child.once("exit", (code, signal) => {
        if (!listeningEvent) {
          clearTimeout(timer);
          reject(
            new Error(
              `Gateway exited before listening (code=${String(code)} signal=${String(signal)}): stderr=${stderr}`,
            ),
          );
        }
      });
    });

    if (listeningEvent.host !== "127.0.0.1") {
      throw new Error(
        `Expected loopback binding 127.0.0.1, got ${String(listeningEvent.host)}`,
      );
    }

    const baseUrl = `http://127.0.0.1:${listeningEvent.port}`;
    await pollHealthz(baseUrl);

    return {
      child,
      host: listeningEvent.host,
      port: listeningEvent.port,
      baseUrl,
      ledgerPath,
      capturePath,
      getLogs: () => ({ stdout, stderr }),
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

function spawnNodeAsync(scriptPath, args, options = {}) {
  const childEnv = {
    ...process.env,
    ...(options.env ?? {}),
  };
  delete childEnv.NODE_TEST_CONTEXT;
  const timeoutMs = options.timeoutMs ?? getE2eTimeoutMs();

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env: childEnv,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, 1_500);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (status, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new Error(
            `Subprocess timed out after ${timeoutMs}ms: ${path.basename(scriptPath)} ${args.join(" ")}\nstderr=${stderr}`,
          ),
        );
        return;
      }
      resolve({ status, signal, stdout, stderr });
    });
  });
}

export function parseLastJsonLine(stdout) {
  const lines = String(stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // Keep scanning upward
    }
  }
  throw new Error(`No JSON object found in stdout: ${stdout}`);
}

export function runEccCli(args, options = {}) {
  assertDistBuilt();
  return spawnNodeAsync(CLI_BIN, args, options);
}

export function runActionScript(relScriptPath, args, options = {}) {
  return spawnNodeAsync(path.join(REPO_ROOT, relScriptPath), args, options);
}
