import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  PathGuardError,
  validateWorkflowSecurity,
} from "@ecc-github-agents/core";
import { assertSafeGatewayUrl } from "../client/gateway-client.js";
import { CliError, CliUsageError } from "../errors.js";
import { assertNoSymlinkInPath, writeFileAtomic } from "../util/fs-atomic.js";

export type InitPreset = "minimal" | "review-only" | "full";

export interface RunInitOptions {
  targetDir: string;
  preset?: InitPreset;
  gatewayUrl?: string;
  image?: string;
  ref?: string;
  owner?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface RunInitResult {
  ok: boolean;
  preset: InitPreset;
  targetDir: string;
  dryRun: boolean;
  files: string[];
}

// Verified pinned third-party GitHub Action SHAs (master-plan.md Section 1.1)
const PINNED_ACTIONS_CHECKOUT_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const PINNED_HARDEN_RUNNER_SHA = "2729a7c62761011636927c1fdd6ae297c79cf96c";

const DEFAULT_OWNER = "ecc-github-agents";
const DEFAULT_GATEWAY_URL = "https://gateway.example.com";
const DEFAULT_REF_PLACEHOLDER = "1111111111111111111111111111111111111111";

const SHA40_RE = /^[0-9a-f]{40}$/;
const ALL_ZEROS_SHA = "0".repeat(40);
const IMAGE_DIGEST_RE = /^[a-z0-9./_-]+@sha256:[0-9a-f]{64}$/;
const OWNER_RE = /^[A-Za-z0-9_.-]+$/;
const GATEWAY_HOST_PORT_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?:\d{1,5}$/i;
const VALID_PRESETS = new Set<InitPreset>(["minimal", "review-only", "full"]);

interface TemplateVars {
  owner: string;
  ref: string;
  image: string;
  gatewayUrl: string;
  gatewayHost: string;
  preset: InitPreset;
}

function renderStaticGatesWorkflow(v: TemplateVars): string {
  return `name: ECC Static Security Gates

on:
  pull_request:
    types: [opened, synchronize, reopened]
  push:
    branches: [main]

permissions: {}

jobs:
  static-gates:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - name: Harden Runner
        uses: step-security/harden-runner@${PINNED_HARDEN_RUNNER_SHA}
        with:
          egress-policy: block
          allowed-endpoints: >
            github.com:443
            ghcr.io:443
            pkg-containers.githubusercontent.com:443

      - name: Checkout Repository
        uses: actions/checkout@${PINNED_ACTIONS_CHECKOUT_SHA}
        with:
          persist-credentials: false

      - name: Run ECC Static Gates
        uses: ${v.owner}/ecc-github-agents/actions/static-gates@${v.ref}
        with:
          repo_path: "."
          ecc_image: "${v.image}"
          mode: "docker"
`;
}

function renderPlanWorkflow(v: TemplateVars): string {
  return `name: ECC Agent Plan

on:
  issues:
    types: [opened, labeled]
  issue_comment:
    types: [created]

permissions: {}

jobs:
  agent-plan:
    uses: ${v.owner}/ecc-github-agents/.github/workflows/reusable-agent-plan.yml@${v.ref}
    permissions:
      contents: read
      issues: write
      id-token: write
    with:
      ecc_image: "${v.image}"
      llm_gateway_url: "${v.gatewayUrl}"
      llm_gateway_host: "${v.gatewayHost}"
      ecc_app_id: "\${{ vars.ECC_APP_ID }}"
      ecc_app_slug: "ecc-automation"
      max_pr_cost_usd: 12.0
    secrets:
      ECC_APP_PRIVATE_KEY: \${{ secrets.ECC_APP_PRIVATE_KEY }}
`;
}

function renderTddImplementWorkflow(v: TemplateVars): string {
  return `name: ECC Agent TDD Implement

on:
  issues:
    types: [labeled]
  issue_comment:
    types: [created]
  workflow_run:
    workflows: ["CI"]
    types: [completed]

permissions: {}

jobs:
  agent-tdd:
    uses: ${v.owner}/ecc-github-agents/.github/workflows/reusable-agent-tdd.yml@${v.ref}
    permissions:
      contents: read
      issues: write
      pull-requests: read
      actions: read
      id-token: write
    with:
      ecc_image: "${v.image}"
      llm_gateway_url: "${v.gatewayUrl}"
      llm_gateway_host: "${v.gatewayHost}"
      ecc_app_id: "\${{ vars.ECC_APP_ID }}"
      ecc_app_slug: "ecc-automation"
      max_heal_attempts: 3
      min_coverage_pct: 80
      max_pr_cost_usd: 12.0
    secrets:
      ECC_APP_PRIVATE_KEY: \${{ secrets.ECC_APP_PRIVATE_KEY }}
`;
}

function renderReviewWorkflow(v: TemplateVars): string {
  return `name: ECC Agent PR Review

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions: {}

jobs:
  agent-review:
    uses: ${v.owner}/ecc-github-agents/.github/workflows/reusable-agent-review.yml@${v.ref}
    permissions:
      contents: read
      pull-requests: write
      checks: write
      security-events: write
      id-token: write
    with:
      ecc_image: "${v.image}"
      llm_gateway_url: "${v.gatewayUrl}"
      llm_gateway_host: "${v.gatewayHost}"
      ecc_app_slug: "ecc-automation"
      refute_min_confidence: 0.8
      max_diff_bytes: 120000
      max_pr_cost_usd: 12.0
`;
}

function renderMemoryCompactWorkflow(v: TemplateVars): string {
  return `name: ECC Agent Memory Compact

on:
  push:
    branches: [main]

permissions: {}

jobs:
  agent-memory:
    uses: ${v.owner}/ecc-github-agents/.github/workflows/reusable-agent-memory.yml@${v.ref}
    permissions:
      contents: read
      id-token: write
    with:
      ecc_image: "${v.image}"
      llm_gateway_url: "${v.gatewayUrl}"
      llm_gateway_host: "${v.gatewayHost}"
      ecc_app_id: "\${{ vars.ECC_APP_ID }}"
      ecc_app_slug: "ecc-automation"
      max_diff_bytes: 120000
      max_pr_cost_usd: 12.0
    secrets:
      ECC_APP_PRIVATE_KEY: \${{ secrets.ECC_APP_PRIVATE_KEY }}
`;
}

function renderConfigJson(v: TemplateVars): string {
  const payload = {
    schemaVersion: "ecc.config.v1",
    preset: v.preset,
    owner: v.owner,
    ref: v.ref,
    image: v.image,
    gatewayUrl: v.gatewayUrl,
    gatewayHost: v.gatewayHost,
    appSlug: "ecc-automation",
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function buildPresetFiles(v: TemplateVars): Array<{ relPath: string; content: string; isWorkflow: boolean }> {
  const configFile = {
    relPath: ".ecc/config.json",
    content: renderConfigJson(v),
    isWorkflow: false,
  };

  if (v.preset === "minimal") {
    return [
      {
        relPath: ".github/workflows/ecc-static-gates.yml",
        content: renderStaticGatesWorkflow(v),
        isWorkflow: true,
      },
      configFile,
    ];
  }

  if (v.preset === "review-only") {
    return [
      {
        relPath: ".github/workflows/ecc-review.yml",
        content: renderReviewWorkflow(v),
        isWorkflow: true,
      },
      configFile,
    ];
  }

  return [
    {
      relPath: ".github/workflows/ecc-plan.yml",
      content: renderPlanWorkflow(v),
      isWorkflow: true,
    },
    {
      relPath: ".github/workflows/ecc-tdd-implement.yml",
      content: renderTddImplementWorkflow(v),
      isWorkflow: true,
    },
    {
      relPath: ".github/workflows/ecc-review.yml",
      content: renderReviewWorkflow(v),
      isWorkflow: true,
    },
    {
      relPath: ".github/workflows/ecc-memory-compact.yml",
      content: renderMemoryCompactWorkflow(v),
      isWorkflow: true,
    },
    configFile,
  ];
}

export function runInit(options: RunInitOptions): RunInitResult {
  const preset = options.preset ?? "review-only";
  if (!VALID_PRESETS.has(preset)) {
    throw new CliUsageError(
      "INVALID_PRESET",
      `Unsupported preset "${String(preset)}". Expected minimal | review-only | full.`,
    );
  }

  const owner = (options.owner ?? DEFAULT_OWNER).trim();
  if (!OWNER_RE.test(owner)) {
    throw new CliUsageError(
      "INVALID_OWNER",
      `Invalid --owner "${owner}". Must match ${OWNER_RE.source}.`,
    );
  }

  const ref =
    options.ref !== undefined ? options.ref.trim() : DEFAULT_REF_PLACEHOLDER;
  if (!SHA40_RE.test(ref) || ref === ALL_ZEROS_SHA) {
    throw new CliUsageError(
      "INVALID_REF",
      `--ref must be a non-zero 40-char lowercase hex commit SHA (got "${ref}")`,
    );
  }

  const defaultImage = `ghcr.io/${owner.toLowerCase()}/ecc-ci-runner@sha256:${"a".repeat(64)}`;
  const image =
    options.image !== undefined ? options.image.trim() : defaultImage;
  if (!IMAGE_DIGEST_RE.test(image)) {
    throw new CliUsageError(
      "INVALID_IMAGE",
      `--image must be pinned to a @sha256:<64-hex> digest matching ${IMAGE_DIGEST_RE.source}`,
    );
  }

  const rawGatewayUrl =
    options.gatewayUrl !== undefined
      ? options.gatewayUrl.trim()
      : DEFAULT_GATEWAY_URL;
  let parsedGatewayUrl: URL;
  try {
    parsedGatewayUrl = assertSafeGatewayUrl(rawGatewayUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid gateway URL";
    throw new CliUsageError("INSECURE_GATEWAY_URL", msg);
  }

  const gatewayUrl = parsedGatewayUrl.toString().replace(/\/+$/, "");
  const defaultPort = parsedGatewayUrl.protocol === "http:" ? "80" : "443";
  const gatewayHost = `${parsedGatewayUrl.hostname}:${parsedGatewayUrl.port || defaultPort}`;
  if (!GATEWAY_HOST_PORT_RE.test(gatewayHost)) {
    throw new CliUsageError(
      "INVALID_GATEWAY_HOST",
      `Derived gateway host "${gatewayHost}" is incompatible with harden-runner / reusable workflows (use a DNS hostname or IPv4 address)`,
    );
  }

  const targetDirAbs = path.resolve(options.targetDir);
  assertNoSymlinkInPath(targetDirAbs);

  const filesToRender = buildPresetFiles({
    owner,
    ref,
    image,
    gatewayUrl,
    gatewayHost,
    preset,
  });

  // Self-validate every generated workflow YAML before touching disk
  for (const item of filesToRender) {
    if (item.isWorkflow) {
      const validation = validateWorkflowSecurity(item.content, item.relPath);
      if (!validation.ok) {
        const detail = validation.violations
          .map((v) => `${v.rule}: ${v.message}`)
          .join("; ");
        throw new CliError(
          "INVALID_GENERATED_WORKFLOW",
          `Generated workflow ${item.relPath} failed static security checks: ${detail}`,
          1,
        );
      }
    }
  }

  const resolvedTargets: Array<{ relPath: string; absPath: string; content: string }> =
    [];

  for (const item of filesToRender) {
    let absPath: string;
    try {
      absPath = assertPathWithinRoot(targetDirAbs, item.relPath);
    } catch (err) {
      if (err instanceof PathGuardError) {
        throw new CliError(err.code, err.message, 1);
      }
      throw err;
    }

    if (!options.force && fs.existsSync(absPath)) {
      throw new CliError(
        "FILE_EXISTS",
        `Refusing to overwrite existing file "${item.relPath}" without --force`,
        1,
      );
    }

    resolvedTargets.push({
      relPath: item.relPath,
      absPath,
      content: item.content,
    });
  }

  const dryRun = Boolean(options.dryRun);
  if (!dryRun) {
    fs.mkdirSync(targetDirAbs, { recursive: true });
    for (const target of resolvedTargets) {
      writeFileAtomic(target.absPath, target.content, 0o644);
    }
  }

  return {
    ok: true,
    preset,
    targetDir: targetDirAbs,
    dryRun,
    files: resolvedTargets.map((t) => t.relPath),
  };
}
