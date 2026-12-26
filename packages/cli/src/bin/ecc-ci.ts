#!/usr/bin/env node
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { redactSecrets } from "@ecc-github-agents/core";
import { runBuildFix } from "../commands/build-fix.js";
import { type InitPreset, runInit } from "../commands/init.js";
import { runMemoryCompact } from "../commands/memory-compact.js";
import { runPlan } from "../commands/plan.js";
import { runReviewDimension } from "../commands/review-dimension.js";
import { runStaticGates } from "../commands/static-gates.js";
import { runTddGreen } from "../commands/tdd-green.js";
import { runTddRed } from "../commands/tdd-red.js";
import { runVerifyFindings } from "../commands/verify-findings.js";
import { CliError, CliUsageError } from "../errors.js";

export const CLI_VERSION = "0.1.0";

export interface CliIoStreams {
  stdout?: { write(chunk: string): unknown };
  stderr?: { write(chunk: string): unknown };
  env?: Record<string, string | undefined>;
}

const USAGE_TEXT = `ecc-ci v${CLI_VERSION} — Deterministic GitHub Agents Automation CLI

Usage:
  ecc-ci <subcommand> [options]

Subcommands:
  static-gates      Run offline 10-rule workflow security & Unicode BiDi gates
  plan              Analyze issue & repository read-only, emit canonical plan + telemetry
  tdd-red           Generate failing RED-phase tests strictly inside test paths
  tdd-green         Implement minimal GREEN code after verifying RedManifestSchema
  build-fix         Generate bounded CI build/test fix with errorHash stall breaker
  review-dimension  Run read-only zero-tool PR review for a single dimension
  verify-findings   Deduplicate findings and run fail-closed skeptic verification
  memory-compact    Compact post-merge lessons into validated ecc.memory.v1 entries
  init              Scaffold SHA-pinned consumer workflows and .ecc/config.json

Global Options:
  -h, --help        Show help
  -v, --version     Show version
`;

function parseStrictFlags<T extends ParseArgsConfig["options"]>(
  args: string[],
  options: T,
): Record<string, string | boolean | undefined> {
  try {
    const parsed = parseArgs({
      args,
      options,
      strict: true,
      allowPositionals: false,
    });
    return parsed.values as Record<string, string | boolean | undefined>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid CLI arguments";
    throw new CliUsageError("INVALID_ARGS", msg);
  }
}

function requireStringFlag(
  values: Record<string, string | boolean | undefined>,
  name: string,
  subcommand: string,
): string {
  const val = values[name];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new CliUsageError(
      "MISSING_FLAG",
      `Subcommand "${subcommand}" requires --${name} <value>`,
    );
  }
  return val;
}

function optionalStringFlag(
  values: Record<string, string | boolean | undefined>,
  name: string,
): string | undefined {
  const val = values[name];
  return typeof val === "string" ? val : undefined;
}

function parsePositiveIntFlag(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliUsageError(
      "INVALID_FLAG_VALUE",
      `--${flagName} must be a positive integer`,
    );
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new CliUsageError(
      "INVALID_FLAG_VALUE",
      `--${flagName} must be >= 1`,
    );
  }
  return num;
}

function writeErrorJson(
  stderr: { write(chunk: string): unknown },
  code: string,
  message: string,
): void {
  const payload = {
    error: true,
    code,
    message: redactSecrets(message).redacted,
  };
  stderr.write(`${JSON.stringify(payload)}\n`);
}

export async function runCli(
  rawArgv: readonly string[] = process.argv.slice(2),
  io: CliIoStreams = {},
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;

  let args = [...rawArgv];

  // Transparently shift optional leading "ecc-ci" token (OCI entrypoint parity)
  if (args[0] === "ecc-ci") {
    args = args.slice(1);
  }

  if (args.length === 0) {
    stderr.write(USAGE_TEXT);
    return 2;
  }

  const first = args[0]!;
  if (first === "--help" || first === "-h") {
    stdout.write(USAGE_TEXT);
    return 0;
  }
  if (first === "--version" || first === "-v") {
    stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }

  const subcommand = first;
  const subArgs = args.slice(1);

  if (subArgs.includes("--help") || subArgs.includes("-h")) {
    stdout.write(USAGE_TEXT);
    return 0;
  }

  try {
    switch (subcommand) {
      case "static-gates": {
        const vals = parseStrictFlags(subArgs, {
          repo: { type: "string" },
          json: { type: "boolean" },
          diff: { type: "string" },
          "changed-files": { type: "string" },
        });
        const repoDir = optionalStringFlag(vals, "repo") ?? ".";
        const diffPath = optionalStringFlag(vals, "diff");
        const changedFilesRaw = optionalStringFlag(vals, "changed-files");
        const changedFiles = changedFilesRaw
          ? changedFilesRaw
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s.length > 0)
          : undefined;
        const diff = diffPath ? fs.readFileSync(diffPath, "utf8") : undefined;

        const result = runStaticGates({
          repoDir,
          env,
          ...(changedFiles !== undefined ? { changedFiles } : {}),
          ...(diff !== undefined ? { diff } : {}),
        });

        if (vals.json === true) {
          stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else if (result.ok) {
          stdout.write(
            `STATIC_GATES_OK files=${result.scannedFiles} workflows=${result.scannedWorkflows} violations=0\n`,
          );
        } else {
          for (const v of result.violations) {
            stdout.write(`${v.file}:${v.line}:${v.rule} ${v.message}\n`);
          }
        }
        return result.ok ? 0 : 1;
      }

      case "plan": {
        const vals = parseStrictFlags(subArgs, {
          repo: { type: "string" },
          "issue-json": { type: "string" },
          "out-plan": { type: "string" },
          "out-telemetry": { type: "string" },
        });
        const result = await runPlan({
          repoDir: requireStringFlag(vals, "repo", "plan"),
          issueJsonPath: requireStringFlag(vals, "issue-json", "plan"),
          outPlanPath: requireStringFlag(vals, "out-plan", "plan"),
          outTelemetryPath: requireStringFlag(vals, "out-telemetry", "plan"),
          env,
        });
        stdout.write(
          `${JSON.stringify({
            ok: true,
            planSha256: result.plan.planSha256,
            blastRadiusTier: result.plan.blastRadiusTier,
            routedSkills: result.routedSkills,
          })}\n`,
        );
        return 0;
      }

      case "tdd-red": {
        const vals = parseStrictFlags(subArgs, {
          repo: { type: "string" },
          spec: { type: "string" },
          "out-manifest": { type: "string" },
          "out-telemetry": { type: "string" },
          "test-command": { type: "string" },
        });
        const testCommand = optionalStringFlag(vals, "test-command");
        const result = await runTddRed({
          repoDir: requireStringFlag(vals, "repo", "tdd-red"),
          specPath: requireStringFlag(vals, "spec", "tdd-red"),
          outManifestPath: requireStringFlag(vals, "out-manifest", "tdd-red"),
          outTelemetryPath: requireStringFlag(vals, "out-telemetry", "tdd-red"),
          ...(testCommand !== undefined ? { testCommand } : {}),
          env,
        });
        stdout.write(
          `${JSON.stringify({
            ok: true,
            testFiles: result.manifest.testFiles,
            ...(result.redExitCode !== undefined
              ? { redExitCode: result.redExitCode }
              : {}),
          })}\n`,
        );
        return 0;
      }

      case "tdd-green": {
        const vals = parseStrictFlags(subArgs, {
          repo: { type: "string" },
          spec: { type: "string" },
          "red-manifest": { type: "string" },
          "out-telemetry": { type: "string" },
          "test-command": { type: "string" },
          "verify-red-first": { type: "boolean" },
        });
        const testCommand = optionalStringFlag(vals, "test-command");
        const result = await runTddGreen({
          repoDir: requireStringFlag(vals, "repo", "tdd-green"),
          specPath: requireStringFlag(vals, "spec", "tdd-green"),
          redManifestPath: requireStringFlag(vals, "red-manifest", "tdd-green"),
          outTelemetryPath: requireStringFlag(
            vals,
            "out-telemetry",
            "tdd-green",
          ),
          ...(testCommand !== undefined ? { testCommand } : {}),
          verifyRedFirst: vals["verify-red-first"] === true,
          env,
        });
        stdout.write(
          `${JSON.stringify({
            ok: true,
            modifiedFiles: result.modifiedFiles,
            ...(result.greenExitCode !== undefined
              ? { greenExitCode: result.greenExitCode }
              : {}),
          })}\n`,
        );
        return 0;
      }

      case "build-fix": {
        const vals = parseStrictFlags(subArgs, {
          repo: { type: "string" },
          "failure-log": { type: "string" },
          "out-telemetry": { type: "string" },
          attempt: { type: "string" },
          "max-attempts": { type: "string" },
          "previous-error-hash": { type: "string" },
        });
        const attempt = parsePositiveIntFlag(
          optionalStringFlag(vals, "attempt"),
          "attempt",
        );
        const maxAttempts = parsePositiveIntFlag(
          optionalStringFlag(vals, "max-attempts"),
          "max-attempts",
        );
        const previousErrorHash = optionalStringFlag(vals, "previous-error-hash");

        const result = await runBuildFix({
          repoDir: requireStringFlag(vals, "repo", "build-fix"),
          failureLogPath: requireStringFlag(vals, "failure-log", "build-fix"),
          outTelemetryPath: requireStringFlag(
            vals,
            "out-telemetry",
            "build-fix",
          ),
          ...(attempt !== undefined ? { attempt } : {}),
          ...(maxAttempts !== undefined ? { maxAttempts } : {}),
          ...(previousErrorHash !== undefined ? { previousErrorHash } : {}),
          env,
        });
        stdout.write(
          `${JSON.stringify({
            ok: result.ok,
            needsHuman: result.needsHuman,
            stalled: result.stalled,
            ...(result.reason !== undefined ? { reason: result.reason } : {}),
            errorHash: result.errorHash,
            modifiedFiles: result.modifiedFiles,
          })}\n`,
        );
        return 0;
      }

      case "review-dimension": {
        const vals = parseStrictFlags(subArgs, {
          context: { type: "string" },
          "rules-dir": { type: "string" },
          out: { type: "string" },
          dimension: { type: "string" },
          agent: { type: "string" },
        });
        const dimension = optionalStringFlag(vals, "dimension");
        const agent = optionalStringFlag(vals, "agent");

        const artifact = await runReviewDimension({
          contextPath: requireStringFlag(vals, "context", "review-dimension"),
          rulesDir: requireStringFlag(vals, "rules-dir", "review-dimension"),
          outPath: requireStringFlag(vals, "out", "review-dimension"),
          ...(dimension !== undefined ? { dimension } : {}),
          ...(agent !== undefined ? { agent } : {}),
          env,
        });
        stdout.write(
          `${JSON.stringify({
            ok: artifact.ok,
            dimension: artifact.dimension,
            agent: artifact.agent,
            findingsCount: artifact.findings.length,
          })}\n`,
        );
        return 0;
      }

      case "verify-findings": {
        const vals = parseStrictFlags(subArgs, {
          "barrier-dir": { type: "string" },
          out: { type: "string" },
        });
        const verdict = await runVerifyFindings({
          barrierDir: requireStringFlag(vals, "barrier-dir", "verify-findings"),
          outPath: requireStringFlag(vals, "out", "verify-findings"),
          env,
        });
        stdout.write(`${JSON.stringify(verdict)}\n`);
        return 0;
      }

      case "memory-compact": {
        const vals = parseStrictFlags(subArgs, {
          diff: { type: "string" },
          input: { type: "string" },
          "memory-dir": { type: "string" },
          "enforce-schema": { type: "string" },
          "commit-sha": { type: "string" },
          "out-telemetry": { type: "string" },
        });
        const diffPath =
          optionalStringFlag(vals, "diff") ?? optionalStringFlag(vals, "input");
        if (!diffPath || diffPath.trim().length === 0) {
          throw new CliUsageError(
            "MISSING_FLAG",
            'Subcommand "memory-compact" requires --diff <file> (or --input <file>)',
          );
        }
        const enforceSchema = optionalStringFlag(vals, "enforce-schema");
        const commitSha = optionalStringFlag(vals, "commit-sha");
        const outTelemetryPath = optionalStringFlag(vals, "out-telemetry");

        const result = await runMemoryCompact({
          diffPath,
          memoryDir: requireStringFlag(vals, "memory-dir", "memory-compact"),
          ...(enforceSchema !== undefined ? { enforceSchema } : {}),
          ...(commitSha !== undefined ? { commitSha } : {}),
          ...(outTelemetryPath !== undefined ? { outTelemetryPath } : {}),
          env,
        });
        stdout.write(
          `${JSON.stringify({
            ok: result.ok,
            writtenFiles: result.writtenFiles,
            skippedEmptyDiff: result.skippedEmptyDiff,
          })}\n`,
        );
        return 0;
      }

      case "init": {
        const vals = parseStrictFlags(subArgs, {
          target: { type: "string" },
          "out-dir": { type: "string" },
          preset: { type: "string" },
          "gateway-url": { type: "string" },
          image: { type: "string" },
          ref: { type: "string" },
          owner: { type: "string" },
          "dry-run": { type: "boolean" },
          force: { type: "boolean" },
        });
        const targetDir =
          optionalStringFlag(vals, "target") ??
          optionalStringFlag(vals, "out-dir");
        if (!targetDir || targetDir.trim().length === 0) {
          throw new CliUsageError(
            "MISSING_FLAG",
            'Subcommand "init" requires --target <dir> (or --out-dir <dir>)',
          );
        }
        const preset = optionalStringFlag(vals, "preset") as
          | InitPreset
          | undefined;
        const gatewayUrl = optionalStringFlag(vals, "gateway-url");
        const image = optionalStringFlag(vals, "image");
        const ref = optionalStringFlag(vals, "ref");
        const owner = optionalStringFlag(vals, "owner");

        const result = runInit({
          targetDir,
          ...(preset !== undefined ? { preset } : {}),
          ...(gatewayUrl !== undefined ? { gatewayUrl } : {}),
          ...(image !== undefined ? { image } : {}),
          ...(ref !== undefined ? { ref } : {}),
          ...(owner !== undefined ? { owner } : {}),
          dryRun: vals["dry-run"] === true,
          force: vals.force === true,
        });
        stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      default:
        writeErrorJson(
          stderr,
          "UNKNOWN_SUBCOMMAND",
          `Unknown subcommand "${subcommand}". Run "ecc-ci --help" for usage.`,
        );
        return 2;
    }
  } catch (err) {
    if (err instanceof CliError) {
      writeErrorJson(stderr, err.code, err.message);
      return err.exitCode;
    }
    const msg = err instanceof Error ? err.message : "Unexpected CLI failure";
    writeErrorJson(stderr, "INTERNAL_ERROR", msg);
    return 1;
  }
}

let isMain = false;
try {
  isMain =
    Boolean(process.argv[1]) &&
    fs.realpathSync(process.argv[1]!) ===
      fs.realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : "Fatal CLI failure";
      writeErrorJson(process.stderr, "FATAL_ERROR", msg);
      process.exitCode = 1;
    });
}
