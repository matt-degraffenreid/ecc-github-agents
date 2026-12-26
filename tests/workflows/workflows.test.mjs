import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "js-yaml";
import {
  PROTECTED_CONFIG_BASENAMES,
  validateWorkflowSecurity,
} from "@ecc-github-agents/core";
import {
  collectAllStepsAndUses,
  discoverAllYamlSurfaces,
  readRepoFile,
  REQUIRED_CALLER_TEMPLATES,
  REQUIRED_COMPOSITE_ACTIONS,
  REQUIRED_REUSABLE_WORKFLOWS,
  TEMPLATE_REUSABLE_USES_RE,
  VERIFIED_ACTION_SHAS,
} from "./helpers.mjs";

const PERM_RANK = Object.freeze({ none: 0, read: 1, write: 2 });

describe("W1-S3 Workflow Security, Contracts & SHA Pinning", () => {
  const surfaces = discoverAllYamlSurfaces();

  it("discovers all required Wave 1C workflows, composite actions, and thin caller templates", () => {
    for (const req of REQUIRED_REUSABLE_WORKFLOWS) {
      assert.ok(
        surfaces.workflows.includes(req),
        `Missing required reusable workflow: ${req}`,
      );
    }
    for (const req of REQUIRED_COMPOSITE_ACTIONS) {
      assert.ok(
        surfaces.actions.includes(req),
        `Missing required composite action: ${req}`,
      );
    }
    for (const req of REQUIRED_CALLER_TEMPLATES) {
      assert.ok(
        surfaces.templates.includes(req),
        `Missing required caller template: ${req}`,
      );
      const lineCount = readRepoFile(req).trimEnd().split(/\r?\n/).length;
      assert.ok(
        lineCount <= 45,
        `Caller template ${req} exceeds 45 lines (got ${lineCount})`,
      );
    }
  });

  it("AC-W1C-01: parses every YAML file under JSON_SCHEMA and passes 10-rule validateWorkflowSecurity with 0 violations", () => {
    for (const relPath of surfaces.all) {
      const content = readRepoFile(relPath);
      const parsed = yaml.load(content, { schema: yaml.JSON_SCHEMA });
      assert.ok(
        parsed && typeof parsed === "object" && !Array.isArray(parsed),
        `${relPath} did not parse to a YAML mapping under JSON_SCHEMA`,
      );

      const result = validateWorkflowSecurity(content, relPath);
      assert.equal(
        result.ok,
        true,
        `${relPath} failed validateWorkflowSecurity:\n${JSON.stringify(result.violations, null, 2)}`,
      );
      assert.equal(result.violations.length, 0);

      if (
        relPath.startsWith(".github/workflows/") ||
        relPath.startsWith("templates/workflows/")
      ) {
        assert.deepEqual(
          parsed.permissions,
          {},
          `${relPath} must declare top-level 'permissions: {}'`,
        );
      }
    }
  });

  it("enforces locked workflow_call signatures, template permission parity, and checkout harden-runner allowlists", () => {
    const reusableDocs = new Map();
    for (const relPath of REQUIRED_REUSABLE_WORKFLOWS) {
      const doc = yaml.load(readRepoFile(relPath), {
        schema: yaml.JSON_SCHEMA,
      });
      reusableDocs.set(relPath, doc);

      const wc = doc.on && doc.on.workflow_call;
      assert.ok(wc, `${relPath} must declare on.workflow_call`);
      assert.equal(wc.inputs.ecc_image.required, true);
      assert.equal(wc.inputs.ecc_image.type, "string");
      assert.equal(wc.inputs.llm_gateway_url.type, "string");
      assert.equal(wc.inputs.llm_gateway_host.type, "string");
      assert.equal(wc.inputs.ecc_app_id.default, "");
      assert.equal(wc.inputs.ecc_app_slug.default, "ecc-automation");
      assert.equal(wc.inputs.max_pr_cost_usd.default, 12);

      for (const [jobId, job] of Object.entries(doc.jobs)) {
        const firstStep = Array.isArray(job.steps) ? job.steps[0] : null;
        assert.ok(
          firstStep &&
            typeof firstStep.uses === "string" &&
            firstStep.uses ===
              `step-security/harden-runner@${VERIFIED_ACTION_SHAS["step-security/harden-runner"]}`,
          `${relPath} job "${jobId}" must run pinned step-security/harden-runner as step 0`,
        );
        assert.equal(
          firstStep.with && firstStep.with["egress-policy"],
          "block",
          `${relPath} job "${jobId}" harden-runner must enforce egress-policy: block`,
        );
      }
    }

    const tddInputs =
      reusableDocs.get(".github/workflows/reusable-agent-tdd.yml").on
        .workflow_call.inputs;
    assert.equal(tddInputs.max_heal_attempts.default, 3);
    assert.equal(tddInputs.min_coverage_pct.default, 80);

    const reviewInputs =
      reusableDocs.get(".github/workflows/reusable-agent-review.yml").on
        .workflow_call.inputs;
    assert.equal(reviewInputs.refute_min_confidence.default, 0.8);
    assert.equal(reviewInputs.max_diff_bytes.default, 120000);

    // Caller template inputs, secrets, and exact nested-job permission parity
    for (const tplPath of REQUIRED_CALLER_TEMPLATES) {
      const tplDoc = yaml.load(readRepoFile(tplPath), {
        schema: yaml.JSON_SCHEMA,
      });
      const jobEntries = Object.values(tplDoc.jobs);
      assert.equal(
        jobEntries.length,
        1,
        `${tplPath} must declare a single thin caller job`,
      );
      const callerJob = jobEntries[0];
      assert.match(callerJob.uses, TEMPLATE_REUSABLE_USES_RE);

      const targetRel = callerJob.uses
        .replace(/^<owner>\/ecc-github-agents\//, "")
        .replace(/@[0-9a-f]{40}$/, "");
      const targetDoc = reusableDocs.get(targetRel);
      assert.ok(targetDoc, `${tplPath} references unknown workflow ${targetRel}`);

      const targetInputs = targetDoc.on.workflow_call.inputs || {};
      const targetSecrets = targetDoc.on.workflow_call.secrets || {};
      for (const key of Object.keys(callerJob.with || {})) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(targetInputs, key),
          `${tplPath} passes unknown input "${key}" to ${targetRel}`,
        );
      }
      for (const key of Object.keys(callerJob.secrets || {})) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(targetSecrets, key),
          `${tplPath} passes unknown secret "${key}" to ${targetRel}`,
        );
      }

      const callerPerms = callerJob.permissions || {};
      const requiredPerms = new Map();
      for (const [nestedJobId, nestedJob] of Object.entries(
        targetDoc.jobs || {},
      )) {
        for (const [scope, level] of Object.entries(
          nestedJob.permissions || {},
        )) {
          const reqRank = PERM_RANK[level];
          assert.ok(
            reqRank !== undefined,
            `${targetRel} job "${nestedJobId}" has unsupported permission level "${level}" for "${scope}"`,
          );
          if (reqRank > (requiredPerms.get(scope) ?? 0)) {
            requiredPerms.set(scope, reqRank);
          }
        }
      }
      for (const [scope, reqRank] of requiredPerms.entries()) {
        const callerLevel = callerPerms[scope];
        const callerRank = PERM_RANK[callerLevel] ?? 0;
        assert.ok(
          callerRank >= reqRank,
          `${tplPath} grants "${scope}: ${String(callerLevel ?? "none")}", insufficient for ${targetRel} (requires rank ${reqRank})`,
        );
      }
      for (const [scope, callerLevel] of Object.entries(callerPerms)) {
        const callerRank = PERM_RANK[callerLevel] ?? 0;
        const reqRank = requiredPerms.get(scope) ?? 0;
        assert.equal(
          callerRank,
          reqRank,
          `${tplPath} over-grants "${scope}: ${String(callerLevel)}" beyond ${targetRel} (required rank ${reqRank})`,
        );
      }
    }

    // Regression: every job combining actions/checkout with harden-runner egress-policy: block must allow github.com:443
    for (const wfPath of [...surfaces.workflows, ...surfaces.templates]) {
      const wfDoc = yaml.load(readRepoFile(wfPath), {
        schema: yaml.JSON_SCHEMA,
      });
      for (const [jobId, job] of Object.entries(wfDoc.jobs || {})) {
        if (!job || !Array.isArray(job.steps)) continue;
        const hardenStep = job.steps.find(
          (s) =>
            s &&
            typeof s.uses === "string" &&
            s.uses.startsWith("step-security/harden-runner@"),
        );
        const hasCheckout = job.steps.some(
          (s) =>
            s &&
            typeof s.uses === "string" &&
            s.uses.startsWith("actions/checkout@"),
        );
        if (
          hasCheckout &&
          hardenStep &&
          hardenStep.with &&
          hardenStep.with["egress-policy"] === "block"
        ) {
          const endpoints = String(hardenStep.with["allowed-endpoints"] || "")
            .split(/\s+/)
            .map((e) => e.trim())
            .filter(Boolean);
          assert.ok(
            endpoints.includes("github.com:443"),
            `${wfPath} job "${jobId}" uses actions/checkout with harden-runner egress-policy: block but omits "github.com:443"`,
          );
        }
      }
    }

    // Composite action input/output contracts
    const staticAction = yaml.load(
      readRepoFile("actions/static-gates/action.yml"),
      { schema: yaml.JSON_SCHEMA },
    );
    assert.deepEqual(Object.keys(staticAction.inputs).sort(), [
      "ecc_image",
      "mode",
      "repo_path",
    ]);
    assert.ok(staticAction.outputs.violation_count);

    const guardAction = yaml.load(
      readRepoFile("actions/config-protection-guard/action.yml"),
      { schema: yaml.JSON_SCHEMA },
    );
    assert.equal(guardAction.inputs.base_sha.required, true);
    assert.ok(guardAction.outputs.checked_files_count);

    const redAction = yaml.load(
      readRepoFile("actions/red-proof-gate/action.yml"),
      { schema: yaml.JSON_SCHEMA },
    );
    assert.equal(redAction.inputs.manifest_path.required, true);
    assert.equal(redAction.inputs.test_command.default, "npm test --");
    assert.ok(redAction.outputs.test_file_count);
    assert.ok(redAction.outputs.red_exit_code);
  });

  it("AC-W1C-03: verifies 100% exact 40-char Action SHA parity and zero banned triggers/actions/approvals", () => {
    for (const relPath of surfaces.all) {
      const content = readRepoFile(relPath);
      const doc = yaml.load(content, { schema: yaml.JSON_SCHEMA });
      const { usesList } = collectAllStepsAndUses(doc);

      assert.equal(
        /\bpull_request_target\b/.test(content),
        false,
        `${relPath} must not reference pull_request_target`,
      );
      assert.equal(
        /\bactions\/cache\b/i.test(content),
        false,
        `${relPath} must not reference actions/cache`,
      );
      assert.equal(
        /["']APPROVE["']/.test(content),
        false,
        `${relPath} must never submit an APPROVE review event`,
      );

      for (const { scope, uses } of usesList) {
        if (uses.startsWith("./")) {
          continue;
        }
        if (
          relPath.startsWith("templates/workflows/") &&
          TEMPLATE_REUSABLE_USES_RE.test(uses)
        ) {
          continue;
        }

        const atIdx = uses.lastIndexOf("@");
        assert.ok(
          atIdx > 0,
          `${relPath} ${scope} uses "${uses}" without pinned @sha`,
        );
        const actionName = uses.slice(0, atIdx);
        const ref = uses.slice(atIdx + 1);
        const expectedSha = VERIFIED_ACTION_SHAS[actionName];
        assert.ok(
          expectedSha,
          `${relPath} ${scope} uses unverified action "${actionName}" not in master-plan.md §1.1 SHA table`,
        );
        assert.equal(
          ref,
          expectedSha,
          `${relPath} ${scope} action "${actionName}" pinned to "${ref}", expected "${expectedSha}"`,
        );
      }
    }
  });

  it("enforces Gate 4 budget-exceeded propagation, fail-closed review barrier, and inline config-protection parity", () => {
    // 1. P1-1: self-heal-ci heal-run must not abort job on budget_exceeded=true so Gate 4 escalate-to-human receives output
    const tddRaw = readRepoFile(".github/workflows/reusable-agent-tdd.yml");
    const tddDoc = yaml.load(tddRaw, { schema: yaml.JSON_SCHEMA });
    const healStep = tddDoc.jobs["self-heal-ci"].steps.find(
      (s) => s.id === "heal-run",
    );
    assert.ok(healStep && typeof healStep.run === "string");
    assert.match(
      healStep.run,
      /if \[\[ "\$\{HEAL_EXIT\}" -ne 0 && "\$\{BUDGET_EXCEEDED\}" != "true" \]\]; then/,
      "self-heal-ci heal-run must allow job completion when BUDGET_EXCEEDED=true so Gate 4 escalate-to-human triggers",
    );

    // 2. P1-2: reusable-agent-review dedup-verify-and-gate must keep fail-closed Check Run reachable on verify-findings failure
    const reviewDoc = yaml.load(
      readRepoFile(".github/workflows/reusable-agent-review.yml"),
      { schema: yaml.JSON_SCHEMA },
    );
    const barrierSteps = reviewDoc.jobs["dedup-verify-and-gate"].steps;
    const verifyStep = barrierSteps.find(
      (s) =>
        typeof s.run === "string" && s.run.includes("verify-findings"),
    );
    const publishStep = barrierSteps.find(
      (s) =>
        typeof s.name === "string" && s.name.includes("fail-closed Check Run"),
    );
    assert.equal(
      verifyStep && verifyStep["continue-on-error"],
      true,
      "verify-findings step must set continue-on-error: true",
    );
    assert.equal(
      publishStep && publishStep.if,
      "${{ !cancelled() }}",
      "publish Check Run step must declare if: ${{ !cancelled() }} so MISSING_VERDICT_ARTIFACT is reachable",
    );

    // 3. P1-3: inline configRe in reusable-agent-tdd.yml & red-proof.mjs must match 100% of Core PROTECTED_CONFIG_BASENAMES
    const regexExtractSources = [
      { label: "reusable-agent-tdd.yml", text: tddRaw },
      {
        label: "actions/red-proof-gate/red-proof.mjs",
        text: readRepoFile("actions/red-proof-gate/red-proof.mjs"),
      },
    ];
    for (const { label, text } of regexExtractSources) {
      assert.equal(
        text.includes("c?mjs"),
        false,
        `${label} must not contain broken c?mjs regex typo`,
      );
      const matches = [
        ...text.matchAll(
          /(?:configRe|PROTECTED_CONFIG_RE)\s*=\s*\n?\s*\/([^\n]+)\/i;/g,
        ),
      ];
      assert.ok(matches.length > 0, `Expected config regex in ${label}`);
      for (const m of matches) {
        const re = new RegExp(m[1], "i");
        for (const basename of PROTECTED_CONFIG_BASENAMES) {
          assert.equal(
            re.test(basename),
            true,
            `${label} config regex missed protected basename "${basename}"`,
          );
        }
      }
    }

    // 4. P1-3 / P2-2: inline RED guard blocks hooks/ and handles git status R/C rename source tokens
    const redStep = tddDoc.jobs["tdd-implement"].steps.find(
      (s) => typeof s.name === "string" && s.name.includes("RED Proof Gate"),
    );
    assert.ok(redStep && typeof redStep.run === "string");
    assert.match(redStep.run, /"hooks\/"/);
    assert.match(redStep.run, /xy\.includes\("R"\) \|\| xy\.includes\("C"\)/);

    // 5. P2-1: reusable-agent-memory consumes max_diff_bytes and max_pr_cost_usd
    const memDoc = yaml.load(
      readRepoFile(".github/workflows/reusable-agent-memory.yml"),
      { schema: yaml.JSON_SCHEMA },
    );
    assert.ok(memDoc.jobs["preflight-and-gate"].outputs.effective_diff_bytes);
    assert.ok(memDoc.jobs["preflight-and-gate"].outputs.effective_budget_usd);
  });
});
