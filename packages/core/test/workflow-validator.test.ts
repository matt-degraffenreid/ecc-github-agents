import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_WORKFLOW_BYTES,
  validateWorkflowSecurity,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../../../fixtures/workflows");

function readFixture(relPath: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, relPath), "utf8");
}

describe("validateWorkflowSecurity (WF00-WF10)", () => {
  it("passes valid hardened CI and reusable caller fixtures with 0 violations", () => {
    for (const rel of ["valid/basic-ci.yml", "valid/reusable-caller.yml"]) {
      const content = readFixture(rel);
      const res = validateWorkflowSecurity(content, rel);
      assert.equal(
        res.ok,
        true,
        `Expected ${rel} to pass, got: ${JSON.stringify(res.violations)}`,
      );
      assert.equal(res.violations.length, 0);
    }
  });

  it("WF00: rejects oversized workflows (> 1 MB), malformed YAML, non-mapping YAML, and alias bombs", () => {
    const oversized = `name: big\n# ${"a".repeat(MAX_WORKFLOW_BYTES + 16)}\n`;
    const sizeRes = validateWorkflowSecurity(oversized, "oversized.yml");
    assert.equal(sizeRes.ok, false);
    assert.equal(sizeRes.violations[0]?.rule, "WF00_SIZE_EXCEEDED");

    const malformed = readFixture("invalid/wf00-malformed.yml");
    const badRes = validateWorkflowSecurity(malformed, "wf00-malformed.yml");
    assert.equal(badRes.ok, false);
    assert.equal(badRes.violations[0]?.rule, "WF00_INVALID_YAML");

    const scalarRes = validateWorkflowSecurity("- just\n- a\n- list\n", "list.yml");
    assert.equal(scalarRes.ok, false);
    assert.equal(scalarRes.violations[0]?.rule, "WF00_INVALID_YAML");

    const aliasBomb = [
      "a: &a [x, x]",
      "b: &b [*a, *a, *a, *a]",
      "c: &c [*b, *b, *b, *b]",
    ].join("\n");
    const bombRes = validateWorkflowSecurity(aliasBomb, "bomb.yml");
    assert.equal(bombRes.ok, false);
    assert.equal(bombRes.violations[0]?.rule, "WF00_INVALID_YAML");
  });

  it("WF01: blocks workflow_run checking out untrusted PR head ref", () => {
    const content = readFixture("invalid/wf01-workflow-run-head-checkout.yml");
    const res = validateWorkflowSecurity(content, "wf01.yml");
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) => v.rule === "WF01_WORKFLOW_RUN_HEAD_CHECKOUT"),
    );
  });

  it("WF02: blocks pull_request_target declared as object, string, or array", () => {
    for (const rel of [
      "invalid/wf02-pull-request-target-object.yml",
      "invalid/wf02-pull-request-target-string.yml",
      "invalid/wf02-pull-request-target-array.yml",
    ]) {
      const res = validateWorkflowSecurity(readFixture(rel), rel);
      assert.equal(res.ok, false, `Expected ${rel} to fail WF02`);
      assert.ok(
        res.violations.some((v) => v.rule === "WF02_NO_PULL_REQUEST_TARGET"),
        `Expected WF02 violation for ${rel}`,
      );
    }
  });

  it("WF03: blocks actions/checkout missing persist-credentials: false", () => {
    const content = readFixture("invalid/wf03-missing-persist-credentials.yml");
    const res = validateWorkflowSecurity(content, "wf03.yml");
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) => v.rule === "WF03_PERSIST_CREDENTIALS"),
    );
  });

  it("WF04: blocks top-level id-token: write and permissions: write-all", () => {
    for (const rel of [
      "invalid/wf04-top-level-id-token.yml",
      "invalid/wf04-permissions-write-all.yml",
    ]) {
      const res = validateWorkflowSecurity(readFixture(rel), rel);
      assert.equal(res.ok, false);
      assert.ok(
        res.violations.some((v) => v.rule === "WF04_TOP_LEVEL_ID_TOKEN"),
        `Expected WF04 on ${rel}`,
      );
    }
  });

  it("WF05: blocks npm/pnpm/bun installs without --ignore-scripts and yarn without --mode=skip-build", () => {
    const npmRes = validateWorkflowSecurity(
      readFixture("invalid/wf05-unsafe-npm-install.yml"),
      "wf05.yml",
    );
    assert.equal(npmRes.ok, false);
    assert.ok(npmRes.violations.some((v) => v.rule === "WF05_UNSAFE_INSTALL"));

    const otherManagers = [
      "name: managers",
      "on: push",
      "permissions: {}",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: |",
      "          pnpm install",
      "          bun add zod",
      "          yarn install",
    ].join("\n");
    const otherRes = validateWorkflowSecurity(otherManagers, "managers.yml");
    assert.equal(otherRes.ok, false);
    const wf05Count = otherRes.violations.filter(
      (v) => v.rule === "WF05_UNSAFE_INSTALL",
    ).length;
    assert.equal(wf05Count, 3);
  });

  it("WF06: blocks actions/cache, actions/cache/restore, and actions/cache/save", () => {
    const cacheRes = validateWorkflowSecurity(
      readFixture("invalid/wf06-actions-cache.yml"),
      "wf06.yml",
    );
    assert.equal(cacheRes.ok, false);
    assert.ok(
      cacheRes.violations.some((v) => v.rule === "WF06_BANNED_ACTIONS_CACHE"),
    );

    const subCacheRes = validateWorkflowSecurity(
      readFixture("invalid/wf06-actions-cache-restore.yml"),
      "wf06-sub.yml",
    );
    assert.equal(subCacheRes.ok, false);
    assert.equal(
      subCacheRes.violations.filter(
        (v) => v.rule === "WF06_BANNED_ACTIONS_CACHE",
      ).length,
      2,
    );
  });

  it("WF07: requires npm audit signatures whenever npm audit runs", () => {
    const res = validateWorkflowSecurity(
      readFixture("invalid/wf07-npm-audit-no-signatures.yml"),
      "wf07.yml",
    );
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) => v.rule === "WF07_AUDIT_SIGNATURES"),
    );
  });

  it("WF08: enforces 40-char SHA pinning across step, reusable workflow, composite action, and docker:// scopes while allowing local ./", () => {
    for (const rel of [
      "invalid/wf08-unpinned-step-action.yml",
      "invalid/wf08-unpinned-reusable-workflow.yml",
      "invalid/wf08-unpinned-composite-action.yml",
    ]) {
      const res = validateWorkflowSecurity(readFixture(rel), rel);
      assert.equal(res.ok, false, `Expected ${rel} to fail WF08`);
      assert.ok(
        res.violations.some((v) => v.rule === "WF08_UNPINNED_ACTION"),
        `Expected WF08 on ${rel}`,
      );
    }

    const dockerAndLocal = [
      "name: docker-local",
      "on: push",
      "permissions: {}",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: ./actions/local-helper",
      "      - uses: docker://alpine:3.20",
    ].join("\n");
    const dockerRes = validateWorkflowSecurity(dockerAndLocal, "docker.yml");
    assert.equal(dockerRes.ok, false);
    assert.equal(
      dockerRes.violations.filter((v) => v.rule === "WF08_UNPINNED_ACTION")
        .length,
      1,
    );
  });

  it("WF09: blocks untrusted GitHub expression interpolation in run scripts", () => {
    const res = validateWorkflowSecurity(
      readFixture("invalid/wf09-untrusted-shell-interp.yml"),
      "wf09.yml",
    );
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) => v.rule === "WF09_UNTRUSTED_SHELL_INTERP"),
    );
  });

  it("WF10: unfolds multiline docker run flags and blocks Trojan Source BiDi characters", () => {
    const dockerRes = validateWorkflowSecurity(
      readFixture("invalid/wf10-unsafe-docker-run.yml"),
      "wf10-docker.yml",
    );
    assert.equal(dockerRes.ok, false);
    const dockerViolation = dockerRes.violations.find(
      (v) => v.rule === "WF10_CONTAINER_OR_UNICODE",
    );
    assert.ok(dockerViolation);
    assert.match(dockerViolation.message, /--user/);
    assert.match(dockerViolation.message, /--cap-drop=ALL/);
    assert.match(dockerViolation.message, /--security-opt=no-new-privileges/);

    const bidiJson = JSON.parse(
      readFixture("invalid/wf10-bidi-workflow.json"),
    ) as { filePath: string; yaml: string };
    const bidiRes = validateWorkflowSecurity(bidiJson.yaml, bidiJson.filePath);
    assert.equal(bidiRes.ok, false);
    assert.ok(
      bidiRes.violations.some(
        (v) =>
          v.rule === "WF10_CONTAINER_OR_UNICODE" &&
          v.message.includes("U+202E"),
      ),
    );
  });
});
