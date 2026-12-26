import yaml from "js-yaml";
import { scanUnicodeSafety } from "./unicode-safety.js";
import {
  detectYamlAliasBomb,
  findLineNumber,
  inspectStepRunScript,
  type RunScriptAuditState,
  type SecurityViolation,
} from "./workflow-rules.js";

export type { SecurityViolation };

export const MAX_WORKFLOW_BYTES = 1_048_576;

export interface ValidationResult {
  ok: boolean;
  violations: SecurityViolation[];
}

interface RawStep {
  uses?: unknown;
  with?: unknown;
  run?: unknown;
}

interface RawJob {
  uses?: unknown;
  steps?: unknown;
}

interface RawWorkflowDoc {
  on?: unknown;
  permissions?: unknown;
  jobs?: unknown;
  runs?: unknown;
}

const PINNED_ACTION_RE =
  /^(?:<owner>|[A-Za-z0-9_.-]+)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)*@[0-9a-f]{40}$/;
const PINNED_DOCKER_USES_RE =
  /^docker:\/\/[A-Za-z0-9._:/-]+@sha256:[0-9a-f]{64}$/;
const ACTIONS_CHECKOUT_RE = /^actions\/checkout(?:\/[^@]+)?(?:@|$)/i;
const ACTIONS_CACHE_RE = /^actions\/cache(?:\/(?:restore|save))?(?:@|$)/i;
const WORKFLOW_RUN_HEAD_REF_RE =
  /github\.event\.workflow_run\.(?:head_[A-Za-z0-9_]+|pull_requests(?:\[\d+\])?\.head\.[A-Za-z0-9_]+)|pull_requests\[\d+\]\.head\.[A-Za-z0-9_]+/;
const WORKFLOW_RUN_HEAD_REPO_RE =
  /github\.event\.workflow_run\.head_repository\b/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasTrigger(onValue: unknown, triggerName: string): boolean {
  if (typeof onValue === "string") {
    return onValue.trim() === triggerName;
  }
  if (Array.isArray(onValue)) {
    return onValue.some(
      (item) => typeof item === "string" && item.trim() === triggerName,
    );
  }
  if (isPlainRecord(onValue)) {
    return Object.prototype.hasOwnProperty.call(onValue, triggerName);
  }
  return false;
}

function collectUsesAndSteps(doc: RawWorkflowDoc): {
  allUses: Array<{ uses: string; scope: string }>;
  allSteps: Array<{ step: RawStep; scope: string }>;
} {
  const allUses: Array<{ uses: string; scope: string }> = [];
  const allSteps: Array<{ step: RawStep; scope: string }> = [];

  if (isPlainRecord(doc.jobs)) {
    for (const [jobId, jobVal] of Object.entries(doc.jobs)) {
      if (!isPlainRecord(jobVal)) continue;
      const job = jobVal as RawJob;
      if (typeof job.uses === "string") {
        allUses.push({ uses: job.uses.trim(), scope: `jobs.${jobId}.uses` });
      }
      if (Array.isArray(job.steps)) {
        for (let idx = 0; idx < job.steps.length; idx += 1) {
          const stepVal = job.steps[idx];
          if (!isPlainRecord(stepVal)) continue;
          const step = stepVal as RawStep;
          const scope = `jobs.${jobId}.steps[${idx}]`;
          allSteps.push({ step, scope });
          if (typeof step.uses === "string") {
            allUses.push({ uses: step.uses.trim(), scope: `${scope}.uses` });
          }
        }
      }
    }
  }

  if (isPlainRecord(doc.runs) && Array.isArray(doc.runs.steps)) {
    for (let idx = 0; idx < doc.runs.steps.length; idx += 1) {
      const stepVal = doc.runs.steps[idx];
      if (!isPlainRecord(stepVal)) continue;
      const step = stepVal as RawStep;
      const scope = `runs.steps[${idx}]`;
      allSteps.push({ step, scope });
      if (typeof step.uses === "string") {
        allUses.push({ uses: step.uses.trim(), scope: `${scope}.uses` });
      }
    }
  }

  return { allUses, allSteps };
}

/**
 * Deterministic 10-rule GitHub Actions & composite action security validator
 * (`WF01`–`WF10`, plus `WF00` size & YAML fail-closed guards).
 */
export function validateWorkflowSecurity(
  yamlText: string,
  filePath: string,
): ValidationResult {
  const violations: SecurityViolation[] = [];

  if (Buffer.byteLength(yamlText, "utf8") > MAX_WORKFLOW_BYTES) {
    return {
      ok: false,
      violations: [
        {
          rule: "WF00_SIZE_EXCEEDED",
          file: filePath,
          line: 1,
          message: `Workflow exceeds maximum allowed size of ${MAX_WORKFLOW_BYTES} bytes`,
          remediation: "Reduce workflow YAML size below 1 MB",
        },
      ],
    };
  }

  // WF10 (Unicode/BiDi scan runs on raw text before parsing so hidden chars fail closed)
  const unicodeResult = scanUnicodeSafety(yamlText, filePath);
  for (const uv of unicodeResult.violations) {
    violations.push({
      rule: "WF10_CONTAINER_OR_UNICODE",
      file: filePath,
      line: uv.line,
      message: uv.message,
      remediation: "Remove unsafe BiDi override, zero-width, or control characters",
    });
  }

  if (detectYamlAliasBomb(yamlText)) {
    violations.push({
      rule: "WF00_INVALID_YAML",
      file: filePath,
      line: 1,
      message:
        "Excessive YAML anchors/aliases detected (possible alias expansion bomb)",
      remediation: "Remove YAML anchors and aliases from workflow definitions",
    });
    return { ok: false, violations };
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(yamlText, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid YAML syntax";
    violations.push({
      rule: "WF00_INVALID_YAML",
      file: filePath,
      line: 1,
      message: `Failed to parse YAML under JSON_SCHEMA: ${msg}`,
      remediation: "Fix YAML syntax errors and avoid non-JSON YAML tags",
    });
    return { ok: false, violations };
  }

  if (!isPlainRecord(parsed)) {
    violations.push({
      rule: "WF00_INVALID_YAML",
      file: filePath,
      line: 1,
      message: "Workflow YAML root must be a mapping object",
      remediation:
        "Provide a valid GitHub Actions workflow or composite action mapping",
    });
    return { ok: false, violations };
  }

  const doc = parsed as RawWorkflowDoc;
  const lines = yamlText.split(/\r?\n/);
  const { allUses, allSteps } = collectUsesAndSteps(doc);

  // WF02: No pull_request_target
  if (hasTrigger(doc.on, "pull_request_target")) {
    violations.push({
      rule: "WF02_NO_PULL_REQUEST_TARGET",
      file: filePath,
      line: findLineNumber(lines, /pull_request_target/),
      message: "Trigger 'pull_request_target' is forbidden",
      remediation: "Use 'pull_request' with read-only permissions instead",
    });
  }

  // WF04: Top-level id-token: write or permissions: write-all
  if (
    doc.permissions === "write-all" ||
    (isPlainRecord(doc.permissions) && doc.permissions["id-token"] === "write")
  ) {
    violations.push({
      rule: "WF04_TOP_LEVEL_ID_TOKEN",
      file: filePath,
      line: findLineNumber(
        lines,
        /permissions\s*:|id-token\s*:\s*write|write-all/,
      ),
      message:
        "Top-level 'permissions: write-all' or 'id-token: write' is forbidden",
      remediation:
        "Set top-level 'permissions: {}' and scope 'id-token: write' only to individual jobs that mint OIDC tokens",
    });
  }

  const hasWorkflowRunTrigger = hasTrigger(doc.on, "workflow_run");

  // WF06 & WF08 across all 3 uses: scopes
  for (const { uses, scope } of allUses) {
    const usesLine = findLineNumber(lines, uses);

    if (ACTIONS_CACHE_RE.test(uses)) {
      violations.push({
        rule: "WF06_BANNED_ACTIONS_CACHE",
        file: filePath,
        line: usesLine,
        message: `Banned cache action "${uses}" referenced at ${scope}`,
        remediation:
          "Remove actions/cache (and actions/cache/restore or save) to prevent Actions cache poisoning",
      });
    }

    if (uses.startsWith("./")) continue;

    if (uses.startsWith("docker://")) {
      if (!PINNED_DOCKER_USES_RE.test(uses)) {
        violations.push({
          rule: "WF08_UNPINNED_ACTION",
          file: filePath,
          line: usesLine,
          message: `Docker action "${uses}" at ${scope} is not pinned to a @sha256 digest`,
          remediation:
            "Pin docker:// references to an immutable @sha256:<64-hex> digest",
        });
      }
      continue;
    }

    if (!PINNED_ACTION_RE.test(uses)) {
      violations.push({
        rule: "WF08_UNPINNED_ACTION",
        file: filePath,
        line: usesLine,
        message: `External reference "${uses}" at ${scope} is not pinned to a 40-char lowercase hex commit SHA`,
        remediation:
          "Pin external actions and reusable workflows to @<40-char-lowercase-sha>",
      });
    }
  }

  const auditState: RunScriptAuditState = {
    hasNpmAudit: false,
    npmAuditLine: 1,
    hasNpmAuditSignatures: false,
  };

  for (const { step, scope } of allSteps) {
    if (
      typeof step.uses === "string" &&
      ACTIONS_CHECKOUT_RE.test(step.uses.trim())
    ) {
      const checkoutLine = findLineNumber(lines, step.uses.trim());
      const withMap = isPlainRecord(step.with) ? step.with : undefined;

      // WF03: actions/checkout must declare persist-credentials: false
      if (!withMap || withMap["persist-credentials"] !== false) {
        violations.push({
          rule: "WF03_PERSIST_CREDENTIALS",
          file: filePath,
          line: checkoutLine,
          message: `actions/checkout at ${scope} omits 'with.persist-credentials: false'`,
          remediation:
            "Set 'with: { persist-credentials: false }' on every actions/checkout step",
        });
      }

      // WF01: workflow_run checking out untrusted PR head ref or head_repository
      if (hasWorkflowRunTrigger && withMap) {
        if (
          typeof withMap.ref === "string" &&
          WORKFLOW_RUN_HEAD_REF_RE.test(withMap.ref)
        ) {
          violations.push({
            rule: "WF01_WORKFLOW_RUN_HEAD_CHECKOUT",
            file: filePath,
            line: findLineNumber(lines, withMap.ref),
            message: `workflow_run checkout at ${scope} checks out untrusted head ref "${withMap.ref}"`,
            remediation:
              "Never check out untrusted PR head code inside a privileged workflow_run job",
          });
        }
        if (
          typeof withMap.repository === "string" &&
          WORKFLOW_RUN_HEAD_REPO_RE.test(withMap.repository)
        ) {
          violations.push({
            rule: "WF01_WORKFLOW_RUN_HEAD_CHECKOUT",
            file: filePath,
            line: findLineNumber(lines, withMap.repository),
            message: `workflow_run checkout at ${scope} checks out untrusted head_repository "${withMap.repository}"`,
            remediation:
              "Never check out untrusted PR head repository inside a privileged workflow_run job",
          });
        }
      }
    }

    if (typeof step.run === "string") {
      inspectStepRunScript(
        step.run,
        scope,
        filePath,
        lines,
        violations,
        auditState,
      );
    }
  }

  if (auditState.hasNpmAudit && !auditState.hasNpmAuditSignatures) {
    violations.push({
      rule: "WF07_AUDIT_SIGNATURES",
      file: filePath,
      line: auditState.npmAuditLine,
      message: "Workflow executes 'npm audit' without 'npm audit signatures'",
      remediation: "Add 'npm audit signatures' alongside 'npm audit'",
    });
  }

  return { ok: violations.length === 0, violations };
}
