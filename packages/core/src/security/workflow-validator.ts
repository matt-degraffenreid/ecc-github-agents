import yaml from "js-yaml";
import { scanUnicodeSafety } from "./unicode-safety.js";

export const MAX_WORKFLOW_BYTES = 1_048_576;

export interface SecurityViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
  remediation?: string;
}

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
const PINNED_DOCKER_USES_RE = /^docker:\/\/[A-Za-z0-9._:/-]+@sha256:[0-9a-f]{64}$/;
const ACTIONS_CHECKOUT_RE = /^actions\/checkout(?:\/[^@]+)?(?:@|$)/i;
const ACTIONS_CACHE_RE = /^actions\/cache(?:\/(?:restore|save))?(?:@|$)/i;
const WORKFLOW_RUN_HEAD_REF_RE =
  /github\.event\.workflow_run\.(?:head_[A-Za-z0-9_]+|pull_requests(?:\[\d+\])?\.head\.[A-Za-z0-9_]+)|pull_requests\[\d+\]\.head\.[A-Za-z0-9_]+/;
const UNTRUSTED_EXPR_RE =
  /\bgithub\.(?:head_ref|event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label))|comment\.body|review\.body|review_comment\.body|discussion\.(?:title|body)))\b/;
const GH_EXPR_RE = /\$\{\{([\s\S]*?)\}\}/g;

const ANCHOR_RE = /(?:^|[\s:[,{])&[A-Za-z_][A-Za-z0-9_-]*(?=$|[\s,\]}])/g;
const ALIAS_RE = /(?:^|[\s:[,{])\*[A-Za-z_][A-Za-z0-9_-]*(?=$|[\s,\]}])/g;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findLineNumber(
  lines: readonly string[],
  matcher: string | RegExp,
  startIndex = 0,
): number {
  for (let i = Math.max(0, startIndex); i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (typeof matcher === "string") {
      if (line.includes(matcher)) {
        return i + 1;
      }
    } else if (matcher.test(line)) {
      return i + 1;
    }
  }
  return 1;
}

function splitShellSegments(script: string): string[] {
  const unfolded = script.replace(/\\\r?\n/g, " ");
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;

  const pushCurrent = (): void => {
    const trimmed = current.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) {
      segments.push(trimmed);
    }
    current = "";
  };

  for (let i = 0; i < unfolded.length; i += 1) {
    const ch = unfolded[i] ?? "";
    const next = unfolded[i + 1] ?? "";

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle && unfolded[i - 1] !== "\\") {
      inDouble = !inDouble;
      current += ch;
      continue;
    }

    if (!inSingle && !inDouble) {
      if (ch === "\n" || ch === "\r" || ch === ";") {
        pushCurrent();
        continue;
      }
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        pushCurrent();
        i += 1;
        continue;
      }
      if (ch === "|") {
        pushCurrent();
        continue;
      }
      if (ch === "#" && (i === 0 || /\s/.test(unfolded[i - 1] ?? ""))) {
        // Skip shell comment until end of line
        while (i < unfolded.length && unfolded[i] !== "\n") {
          i += 1;
        }
        pushCurrent();
        continue;
      }
    }

    current += ch;
  }

  pushCurrent();
  return segments;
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

function detectYamlAliasBomb(yamlText: string): boolean {
  let anchors = 0;
  let aliases = 0;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("#")) {
      continue;
    }
    const anchorMatches = rawLine.match(ANCHOR_RE);
    if (anchorMatches) {
      anchors += anchorMatches.length;
    }
    const aliasMatches = rawLine.match(ALIAS_RE);
    if (aliasMatches) {
      aliases += aliasMatches.length;
    }
  }
  return anchors >= 2 && aliases >= 6;
}

function collectUsesAndSteps(doc: RawWorkflowDoc): {
  allUses: Array<{ uses: string; scope: string }>;
  allSteps: Array<{ step: RawStep; scope: string }>;
} {
  const allUses: Array<{ uses: string; scope: string }> = [];
  const allSteps: Array<{ step: RawStep; scope: string }> = [];

  if (isPlainRecord(doc.jobs)) {
    for (const [jobId, jobVal] of Object.entries(doc.jobs)) {
      if (!isPlainRecord(jobVal)) {
        continue;
      }
      const job = jobVal as RawJob;
      if (typeof job.uses === "string") {
        allUses.push({ uses: job.uses.trim(), scope: `jobs.${jobId}.uses` });
      }
      if (Array.isArray(job.steps)) {
        for (let idx = 0; idx < job.steps.length; idx += 1) {
          const stepVal = job.steps[idx];
          if (!isPlainRecord(stepVal)) {
            continue;
          }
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
      if (!isPlainRecord(stepVal)) {
        continue;
      }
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

  // WF10 (Unicode/BiDi scan runs on raw text before parsing so hidden chars always fail closed)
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
      message: "Excessive YAML anchors/aliases detected (possible alias expansion bomb)",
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
      remediation: "Provide a valid GitHub Actions workflow or composite action mapping",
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
      line: findLineNumber(lines, /permissions\s*:|id-token\s*:\s*write|write-all/),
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

    if (uses.startsWith("./")) {
      continue;
    }

    if (uses.startsWith("docker://")) {
      if (!PINNED_DOCKER_USES_RE.test(uses)) {
        violations.push({
          rule: "WF08_UNPINNED_ACTION",
          file: filePath,
          line: usesLine,
          message: `Docker action "${uses}" at ${scope} is not pinned to a @sha256 digest`,
          remediation: "Pin docker:// references to an immutable @sha256:<64-hex> digest",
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
        remediation: "Pin external actions and reusable workflows to @<40-char-lowercase-sha>",
      });
    }
  }

  let hasNpmAudit = false;
  let npmAuditLine = 1;
  let hasNpmAuditSignatures = false;

  // Step-level checks: WF01, WF03, WF05, WF07, WF09, WF10 (docker run)
  for (const { step, scope } of allSteps) {
    if (typeof step.uses === "string" && ACTIONS_CHECKOUT_RE.test(step.uses.trim())) {
      const checkoutLine = findLineNumber(lines, step.uses.trim());
      const withMap = isPlainRecord(step.with) ? step.with : undefined;

      // WF03: actions/checkout must declare persist-credentials: false
      if (!withMap || withMap["persist-credentials"] !== false) {
        violations.push({
          rule: "WF03_PERSIST_CREDENTIALS",
          file: filePath,
          line: checkoutLine,
          message: `actions/checkout at ${scope} omits 'with.persist-credentials: false'`,
          remediation: "Set 'with: { persist-credentials: false }' on every actions/checkout step",
        });
      }

      // WF01: workflow_run checking out untrusted PR head
      if (hasWorkflowRunTrigger && withMap && typeof withMap.ref === "string") {
        if (WORKFLOW_RUN_HEAD_REF_RE.test(withMap.ref)) {
          violations.push({
            rule: "WF01_WORKFLOW_RUN_HEAD_CHECKOUT",
            file: filePath,
            line: findLineNumber(lines, withMap.ref),
            message: `workflow_run checkout at ${scope} checks out untrusted head ref "${withMap.ref}"`,
            remediation:
              "Never check out untrusted PR head code inside a privileged workflow_run job",
          });
        }
      }
    }

    if (typeof step.run !== "string") {
      continue;
    }

    const runScript = step.run;

    // WF09: Untrusted GitHub expression interpolation inside run:
    GH_EXPR_RE.lastIndex = 0;
    let exprMatch: RegExpExecArray | null = GH_EXPR_RE.exec(runScript);
    while (exprMatch !== null) {
      const exprBody = exprMatch[1] ?? "";
      if (UNTRUSTED_EXPR_RE.test(exprBody)) {
        violations.push({
          rule: "WF09_UNTRUSTED_SHELL_INTERP",
          file: filePath,
          line: findLineNumber(lines, exprMatch[0]),
          message: `Untrusted expression "${exprMatch[0]}" interpolated directly in shell at ${scope}`,
          remediation:
            "Pass untrusted GitHub context values via step env: variables and double-quote them in Bash",
        });
      }
      exprMatch = GH_EXPR_RE.exec(runScript);
    }

    const segments = splitShellSegments(runScript);
    for (const seg of segments) {
      // Ignore pure echo/printf statements when checking package installs / docker runs
      const isEcho = /^(?:echo|printf)\s+/.test(seg);
      if (isEcho) {
        continue;
      }

      // WF05: Unsafe package manager install without lifecycle script suppression
      if (
        /\bnpm\s+(?:ci|install|i)\b/.test(seg) &&
        !/--ignore-scripts\b/.test(seg)
      ) {
        violations.push({
          rule: "WF05_UNSAFE_INSTALL",
          file: filePath,
          line: findLineNumber(lines, /\bnpm\s+(?:ci|install|i)\b/),
          message: `Unsafe npm install without '--ignore-scripts' at ${scope}`,
          remediation: "Always pass '--ignore-scripts' to npm ci / npm install",
        });
      }
      if (
        /\b(?:pnpm|bun)\s+(?:install|i|add)\b/.test(seg) &&
        !/--ignore-scripts\b/.test(seg)
      ) {
        violations.push({
          rule: "WF05_UNSAFE_INSTALL",
          file: filePath,
          line: findLineNumber(lines, /\b(?:pnpm|bun)\s+(?:install|i|add)\b/),
          message: `Unsafe pnpm/bun install without '--ignore-scripts' at ${scope}`,
          remediation: "Always pass '--ignore-scripts' to pnpm/bun install commands",
        });
      }
      if (
        /\byarn\s+(?:install|add)\b/.test(seg) &&
        !/--mode(?:=|\s+)skip-build\b/.test(seg)
      ) {
        violations.push({
          rule: "WF05_UNSAFE_INSTALL",
          file: filePath,
          line: findLineNumber(lines, /\byarn\s+(?:install|add)\b/),
          message: `Unsafe yarn install without '--mode=skip-build' at ${scope}`,
          remediation: "Pass '--mode=skip-build' to yarn install commands",
        });
      }

      // WF07: Track npm audit vs npm audit signatures
      if (/\bnpm\s+audit\s+signatures\b/.test(seg)) {
        hasNpmAuditSignatures = true;
      } else if (/\bnpm\s+audit\b/.test(seg)) {
        hasNpmAudit = true;
        npmAuditLine = findLineNumber(lines, /\bnpm\s+audit\b/);
      }

      // WF10: Hardened docker run flags (checked on unfolded multiline shell)
      if (/\bdocker\s+run\b/.test(seg)) {
        const missingFlags: string[] = [];
        if (!/--user(?:=|\s+)/.test(seg)) {
          missingFlags.push("--user");
        }
        if (!/--cap-drop(?:=|\s+)["']?ALL["']?/i.test(seg)) {
          missingFlags.push("--cap-drop=ALL");
        }
        if (!/--security-opt(?:=|\s+)["']?no-new-privileges(?::true)?["']?/.test(seg)) {
          missingFlags.push("--security-opt=no-new-privileges");
        }
        if (missingFlags.length > 0) {
          violations.push({
            rule: "WF10_CONTAINER_OR_UNICODE",
            file: filePath,
            line: findLineNumber(lines, /\bdocker\s+run\b/),
            message: `Unhardened 'docker run' at ${scope} missing required flag(s): ${missingFlags.join(", ")}`,
            remediation:
              "Add --user, --cap-drop=ALL, and --security-opt=no-new-privileges:true to every docker run invocation",
          });
        }
      }
    }
  }

  if (hasNpmAudit && !hasNpmAuditSignatures) {
    violations.push({
      rule: "WF07_AUDIT_SIGNATURES",
      file: filePath,
      line: npmAuditLine,
      message: "Workflow executes 'npm audit' without 'npm audit signatures'",
      remediation: "Add 'npm audit signatures' alongside 'npm audit'",
    });
  }

  return { ok: violations.length === 0, violations };
}
