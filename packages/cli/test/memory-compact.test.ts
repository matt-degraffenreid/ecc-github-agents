import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { parseMemoryDocument } from "@ecc-github-agents/core";
import { CliError, runMemoryCompact } from "../dist/index.js";
import {
  createTempDir,
  makeGatewayResponse,
  makeSyntheticGitHubToken,
  removeTempDir,
  startStubHttpServer,
} from "./helpers/stub-server.ts";

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    removeTempDir(dir);
  }
});

describe("memory-compact — ecc.memory.v1 enforcement, empty diff & security rejections", () => {
  const validSha = "abcdef0123456789abcdef0123456789abcdef01";

  it("no-ops on empty diff without calling gateway and writes valid mem_*.md entries on non-empty diff", async () => {
    const work = createTempDir("ecc-mem-");
    tempDirs.push(work);
    const memDir = path.join(work, ".ecc", "memory", "team");
    const emptyDiff = path.join(work, "empty.diff");
    fs.writeFileSync(emptyDiff, "   \n", "utf8");

    const noop = await runMemoryCompact({
      diffPath: emptyDiff,
      memoryDir: memDir,
      enforceSchema: "ecc.memory.v1",
      commitSha: validSha,
      env: {},
    });
    assert.equal(noop.skippedEmptyDiff, true);
    assert.deepEqual(noop.writtenFiles, []);

    const realDiff = path.join(work, "commit.diff");
    fs.writeFileSync(
      realDiff,
      "diff --git a/a.ts b/a.ts\n+export const x = 1;\n",
      "utf8",
    );

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "fast" };
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({
            entries: [
              {
                schemaVersion: "ecc.memory.v1",
                id: "mem_strict_imports",
                scope: "team",
                trust: "unreviewed",
                kind: "lesson",
                title: "Use NodeNext .js import extensions",
                body: "Always append .js extensions to relative ESM imports.",
                sourceCommitSha: validSha,
              },
            ],
          }),
        ),
      };
    });

    try {
      const res = await runMemoryCompact({
        diffPath: realDiff,
        memoryDir: memDir,
        enforceSchema: "ecc.memory.v1",
        commitSha: validSha,
        env: {
          LLM_GATEWAY_URL: server.url,
          LLM_GATEWAY_OIDC_TOKEN: "oidc-mem-token",
        },
      });
      assert.deepEqual(res.writtenFiles, ["mem_strict_imports.md"]);
      const content = fs.readFileSync(
        path.join(memDir, "mem_strict_imports.md"),
        "utf8",
      );
      const parsedDoc = parseMemoryDocument(content);
      assert.equal(parsedDoc.ok, true);
      if (parsedDoc.ok) {
        assert.equal(parsedDoc.data.trust, "unreviewed");
        assert.equal(parsedDoc.data.sourceCommitSha, validSha);
      }
    } finally {
      await server.close();
    }
  });

  it("rejects missing/non-unreviewed trust, BiDi chars, secret tokens, invalid schema/sha, and symlinks (AC-W1B-02)", async () => {
    const work = createTempDir("ecc-mem-bad-");
    tempDirs.push(work);
    const memDir = path.join(work, "mem");
    const diffPath = path.join(work, "c.diff");
    fs.writeFileSync(diffPath, "+change\n", "utf8");

    const synthSecret = makeSyntheticGitHubToken();
    let mode: "missing-trust" | "trusted" | "bidi" | "secret" = "missing-trust";

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "fast" };
      const entriesByMode: Record<typeof mode, unknown> = {
        "missing-trust": [
          {
            id: "mem_no_trust",
            kind: "lesson",
            title: "No trust field",
            body: "Safe body",
          },
        ],
        trusted: [
          {
            id: "mem_spoof_trust",
            trust: "trusted",
            kind: "lesson",
            title: "Spoofed trust",
            body: "Safe body",
          },
        ],
        bidi: [
          {
            id: "mem_bidi",
            trust: "unreviewed",
            kind: "lesson",
            title: "Safe\u202Etitle",
            body: "Body",
          },
        ],
        secret: [
          {
            id: "mem_secret",
            trust: "unreviewed",
            kind: "lesson",
            title: "Contains secret",
            body: `Leaked token: ${synthSecret}`,
          },
        ],
      };
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify({ entries: entriesByMode[mode] }),
        ),
      };
    });

    try {
      const env = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-mem-token",
      };

      for (const m of ["missing-trust", "trusted", "bidi", "secret"] as const) {
        mode = m;
        await assert.rejects(
          () =>
            runMemoryCompact({
              diffPath,
              memoryDir: memDir,
              enforceSchema: "ecc.memory.v1",
              commitSha: validSha,
              env,
            }),
          (err: unknown) =>
            err instanceof CliError && err.code === "INVALID_MEMORY_ENTRY",
        );
      }

      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: memDir,
            enforceSchema: "ecc.memory.v2",
            commitSha: validSha,
            env,
          }),
        (err: unknown) => err instanceof CliError && err.code === "INVALID_SCHEMA",
      );

      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: memDir,
            enforceSchema: "ecc.memory.v1",
            commitSha: "not-a-sha",
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_COMMIT_SHA",
      );

      const realDir = path.join(work, "real");
      const symDir = path.join(work, "sym");
      fs.mkdirSync(realDir, { recursive: true });
      fs.symlinkSync(realDir, symDir);
      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: symDir,
            enforceSchema: "ecc.memory.v1",
            commitSha: validSha,
            env,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "SYMLINK_FORBIDDEN",
      );
    } finally {
      await server.close();
    }
  });

  it("supports markdown documents format, zero-entry no-op, duplicate ID rejection, 402 flush, and bare array entries", async () => {
    const work = createTempDir("ecc-mem-edge-");
    tempDirs.push(work);
    const diffPath = path.join(work, "d.diff");
    fs.writeFileSync(diffPath, "+const z = 1;\n", "utf8");
    const memDir = path.join(work, "mem");
    const telPath = path.join(work, "mem-tel.json");

    const server = await startStubHttpServer((_req, bodyText) => {
      const parsed = JSON.parse(bodyText) as { runId: string; tier: "fast" };
      if (parsed.runId === "mem-docs") {
        const md = [
          "---",
          "schemaVersion: ecc.memory.v1",
          "id: mem_doc_lesson",
          "scope: team",
          "trust: unreviewed",
          "kind: decision",
          "title: Use atomic writes",
          `sourceCommitSha: ${validSha}`,
          "---",
          "",
          "Always write temp files and rename atomically.",
        ].join("\n");
        return {
          status: 200,
          body: makeGatewayResponse(parsed, JSON.stringify({ documents: [md] })),
        };
      }
      if (parsed.runId === "mem-empty") {
        return {
          status: 200,
          body: makeGatewayResponse(parsed, JSON.stringify({ entries: [] })),
        };
      }
      if (parsed.runId === "mem-dup") {
        const item = {
          id: "mem_dup_id",
          trust: "unreviewed",
          kind: "note",
          title: "Dup",
          body: "Dup body",
        };
        return {
          status: 200,
          body: makeGatewayResponse(parsed, JSON.stringify({ entries: [item, item] })),
        };
      }
      if (parsed.runId === "mem-402") {
        return { status: 402, body: { error: "BUDGET_EXCEEDED", costUsd: 0.3 } };
      }
      if (parsed.runId === "mem-bad-doc") {
        return {
          status: 200,
          body: makeGatewayResponse(
            parsed,
            JSON.stringify({ documents: ["not frontmatter"] }),
          ),
        };
      }
      if (parsed.runId === "mem-bad-sha-doc") {
        const md = [
          "---",
          "schemaVersion: ecc.memory.v1",
          "id: mem_wrong_sha",
          "scope: team",
          "trust: unreviewed",
          "kind: fact",
          "title: Wrong SHA",
          `sourceCommitSha: ${"f".repeat(40)}`,
          "---",
          "",
          "Body",
        ].join("\n");
        return {
          status: 200,
          body: makeGatewayResponse(parsed, JSON.stringify({ documents: [md] })),
        };
      }
      return {
        status: 200,
        body: makeGatewayResponse(
          parsed,
          JSON.stringify([
            {
              id: "mem_array_entry",
              trust: "unreviewed",
              kind: "fact",
              title: "Array format",
              body: "Works with bare array response.",
            },
          ]),
        ),
      };
    });

    try {
      const baseEnv = {
        LLM_GATEWAY_URL: server.url,
        LLM_GATEWAY_OIDC_TOKEN: "oidc-edge-token",
      };

      const docRes = await runMemoryCompact({
        diffPath,
        memoryDir: memDir,
        enforceSchema: "ecc.memory.v1",
        commitSha: validSha,
        outTelemetryPath: telPath,
        env: { ...baseEnv, ECC_RUN_ID: "mem-docs" },
      });
      assert.deepEqual(docRes.writtenFiles, ["mem_doc_lesson.md"]);
      assert.ok(fs.existsSync(telPath));

      const emptyRes = await runMemoryCompact({
        diffPath,
        memoryDir: memDir,
        enforceSchema: "ecc.memory.v1",
        commitSha: validSha,
        outTelemetryPath: telPath,
        env: { ...baseEnv, ECC_RUN_ID: "mem-empty" },
      });
      assert.deepEqual(emptyRes.writtenFiles, []);

      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: memDir,
            enforceSchema: "ecc.memory.v1",
            commitSha: validSha,
            env: { ...baseEnv, ECC_RUN_ID: "mem-dup" },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "DUPLICATE_MEMORY_ID",
      );

      const tel402 = path.join(work, "mem-402-tel.json");
      await assert.rejects(() =>
        runMemoryCompact({
          diffPath,
          memoryDir: memDir,
          commitSha: validSha,
          outTelemetryPath: tel402,
          env: { ...baseEnv, ECC_RUN_ID: "mem-402" },
        }),
      );
      assert.equal(JSON.parse(fs.readFileSync(tel402, "utf8")).budgetExceeded, true);

      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: memDir,
            commitSha: validSha,
            env: { ...baseEnv, ECC_RUN_ID: "mem-bad-doc" },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_MEMORY_ENTRY",
      );

      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath,
            memoryDir: memDir,
            commitSha: validSha,
            env: { ...baseEnv, ECC_RUN_ID: "mem-bad-sha-doc" },
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "INVALID_COMMIT_SHA",
      );

      const arrRes = await runMemoryCompact({
        diffPath,
        memoryDir: memDir,
        commitSha: validSha,
        env: { ...baseEnv, ECC_RUN_ID: "mem-arr" },
      });
      assert.deepEqual(arrRes.writtenFiles, ["mem_array_entry.md"]);

      await assert.rejects(
        () =>
          runMemoryCompact({
            diffPath: path.join(work, "missing.diff"),
            memoryDir: memDir,
            commitSha: validSha,
            env: baseEnv,
          }),
        (err: unknown) =>
          err instanceof CliError && err.code === "FILE_READ_ERROR",
      );
    } finally {
      await server.close();
    }
  });
});
