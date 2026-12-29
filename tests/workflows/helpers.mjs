import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../..");

/**
 * Authoritative 16-entry verified 40-char Action SHA table (`master-plan.md` §1.1).
 */
export const VERIFIED_ACTION_SHAS = Object.freeze({
  "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
  "actions/setup-node": "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
  "actions/create-github-app-token": "acaece7d8da19e4b5d04e168913c70a76932682e",
  "actions/upload-artifact": "cf430e030ddbb5b0abf93d22962f4752f3646cd9",
  "actions/download-artifact": "9000827ccba6bdab643e8b6fd33ac0654aef8333",
  "actions/github-script": "3a2844b7e9c422d3c10d287c895573f7108da1b3",
  "step-security/harden-runner": "2729a7c62761011636927c1fdd6ae297c79cf96c",
  "github/codeql-action/upload-sarif": "85fbd84f16fa50e45d9220231f4d97196476e3bf",
  "affaan-m/agentshield": "b0891303bdcd6037376a94263d45cfd2ff3dfb98",
  "docker/setup-qemu-action": "99012661954931238ded8c8b007157a8430204e1",
  "docker/setup-buildx-action": "f87e5991a6d7451dcb8d9637bfbc97413f497069",
  "docker/login-action": "8aa5831fb8d48d8f76594c7ddde61ae58019f550",
  "docker/build-push-action": "c3c9e263c25d99ce0380d002d59b67737d91b0dc",
  "sigstore/cosign-installer": "881c63bd87e38389154debd8331404ce7ca8a3ab",
  "anchore/sbom-action": "dfcb83b97731532d72be422cbc51ee64adb6fd56",
  "softprops/action-gh-release": "4b16ca36ffa01f3b44351ceb81325d21f48602d5",
  "google-github-actions/auth": "9f7340860df7cdfaba9f643d21e26ff0024a5e77",
  "google-github-actions/setup-gcloud": "aa5489c8933f4cc7a4f7d45035b3b1440c9c10db",
});

export const TEMPLATE_REUSABLE_USES_RE =
  /^<owner>\/ecc-github-agents\/\.github\/workflows\/reusable-agent-(?:plan|tdd|review|memory)\.yml@0{40}$/;

export const REQUIRED_REUSABLE_WORKFLOWS = Object.freeze([
  ".github/workflows/reusable-agent-plan.yml",
  ".github/workflows/reusable-agent-tdd.yml",
  ".github/workflows/reusable-agent-review.yml",
  ".github/workflows/reusable-agent-memory.yml",
]);

export const REQUIRED_COMPOSITE_ACTIONS = Object.freeze([
  "actions/static-gates/action.yml",
  "actions/config-protection-guard/action.yml",
  "actions/red-proof-gate/action.yml",
]);

export const REQUIRED_CALLER_TEMPLATES = Object.freeze([
  "templates/workflows/agent-plan.yml",
  "templates/workflows/agent-tdd-implement.yml",
  "templates/workflows/agent-review-pr.yml",
  "templates/workflows/agent-memory-compact.yml",
]);

function listYamlFilesInDir(relDir) {
  const absDir = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(absDir)) {
    return [];
  }
  return fs
    .readdirSync(absDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml")),
    )
    .map((entry) => path.posix.join(relDir, entry.name))
    .sort();
}

export function discoverActionYamlFiles() {
  const actionsDir = path.join(REPO_ROOT, "actions");
  if (!fs.existsSync(actionsDir)) {
    return [];
  }
  const found = [];
  for (const entry of fs.readdirSync(actionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const fname of ["action.yml", "action.yaml"]) {
      const candidate = path.join(actionsDir, entry.name, fname);
      if (fs.existsSync(candidate)) {
        found.push(path.posix.join("actions", entry.name, fname));
      }
    }
  }
  return found.sort();
}

export function discoverActionMjsFiles() {
  const actionsDir = path.join(REPO_ROOT, "actions");
  if (!fs.existsSync(actionsDir)) {
    return [];
  }
  const found = [];
  for (const entry of fs.readdirSync(actionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const subDir = path.join(actionsDir, entry.name);
    for (const child of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (child.isFile() && child.name.endsWith(".mjs")) {
        found.push(path.posix.join("actions", entry.name, child.name));
      }
    }
  }
  return found.sort();
}

export function discoverAllYamlSurfaces() {
  const workflows = listYamlFilesInDir(".github/workflows");
  const actions = discoverActionYamlFiles();
  const templates = listYamlFilesInDir("templates/workflows");
  return {
    workflows,
    actions,
    templates,
    all: [...workflows, ...actions, ...templates],
  };
}

export function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

export function collectAllStepsAndUses(doc) {
  const steps = [];
  const usesList = [];

  if (doc && typeof doc.jobs === "object" && doc.jobs !== null) {
    for (const [jobId, job] of Object.entries(doc.jobs)) {
      if (!job || typeof job !== "object") continue;
      if (typeof job.uses === "string") {
        usesList.push({ scope: `jobs.${jobId}.uses`, uses: job.uses.trim() });
      }
      if (Array.isArray(job.steps)) {
        job.steps.forEach((step, idx) => {
          if (!step || typeof step !== "object") return;
          const scope = `jobs.${jobId}.steps[${idx}]`;
          steps.push({ scope, step });
          if (typeof step.uses === "string") {
            usesList.push({ scope: `${scope}.uses`, uses: step.uses.trim() });
          }
        });
      }
    }
  }

  if (doc && doc.runs && Array.isArray(doc.runs.steps)) {
    doc.runs.steps.forEach((step, idx) => {
      if (!step || typeof step !== "object") return;
      const scope = `runs.steps[${idx}]`;
      steps.push({ scope, step });
      if (typeof step.uses === "string") {
        usesList.push({ scope: `${scope}.uses`, uses: step.uses.trim() });
      }
    });
  }

  return { steps, usesList };
}

export function extractNodeHeredocs(shellScript) {
  const blocks = [];
  const lines = shellScript.split(/\r?\n/);
  const startRe = /\bnode\b([^\n]*)<<['"]?([A-Za-z0-9_]+)['"]?/;

  for (let i = 0; i < lines.length; i += 1) {
    const match = startRe.exec(lines[i] ?? "");
    if (!match) continue;
    const nodeFlags = match[1] ?? "";
    const delimiter = match[2];
    const isModule = nodeFlags.includes("--input-type=module");
    const bodyLines = [];
    let closed = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      if ((lines[j] ?? "").trim() === delimiter) {
        i = j;
        closed = true;
        break;
      }
      bodyLines.push(lines[j] ?? "");
    }
    assert.equal(
      closed,
      true,
      `Unterminated node heredoc delimiter "${delimiter}"`,
    );
    blocks.push({ isModule, code: bodyLines.join("\n") });
  }
  return blocks;
}

export function runGitIn(dir, args) {
  const res = spawnSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
    { cwd: dir, shell: false, encoding: "utf8" },
  );
  assert.equal(
    res.status,
    0,
    `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`,
  );
  return res.stdout.trim();
}

export function createTempGitRepo(prefix = "ecc-wf-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  runGitIn(dir, ["init", "-b", "main"]);
  runGitIn(dir, ["config", "user.name", "ECC Test"]);
  runGitIn(dir, ["config", "user.email", "test@example.com"]);
  runGitIn(dir, ["config", "commit.gpgsign", "false"]);

  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "tmp-repo", type: "module" }, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, "src/app.mjs"),
    "export function add(a, b) {\n  return a + b;\n}\n",
  );
  fs.writeFileSync(
    path.join(dir, "test/app.test.mjs"),
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { add } from "../src/app.mjs";\ntest("add works", () => {\n  assert.equal(add(1, 2), 3);\n});\n',
  );

  runGitIn(dir, ["add", "-A"]);
  runGitIn(dir, ["commit", "-m", "chore: initial fixture"]);
  const baseSha = runGitIn(dir, ["rev-parse", "HEAD"]);

  return {
    dir,
    baseSha,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
