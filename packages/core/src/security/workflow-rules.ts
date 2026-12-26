import {
  splitShellSegments,
  stripLeadingEnvAssignments,
  tokenizeShellCommand,
} from "./workflow-shell.js";

export interface SecurityViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
  remediation?: string;
}

const BLOCK_SCALAR_HEADER_RE =
  /(?:^|:\s*|-\s+)(?:[|>][+-]?\d*|[|>]\d*[+-]?)\s*(?:#.*)?$/;
const ANCHOR_RE = /(?:^|[\s:[,{])&[A-Za-z0-9_][A-Za-z0-9_-]*(?=$|[\s,\]}])/g;
const ALIAS_RE = /(?:^|[\s:[,{])\*[A-Za-z0-9_][A-Za-z0-9_-]*(?=$|[\s,\]}])/g;

const UNTRUSTED_EXPR_RE =
  /\bgithub\.(?:head_ref|event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label))|comment\.body|review\.body|review_comment\.body|discussion\.(?:title|body)|head_commit\.message|commits\[\d+\]\.message))\b/;
const GH_EXPR_RE = /\$\{\{([\s\S]*?)\}\}/g;

const NPM_VALUE_FLAGS = new Set([
  "--prefix",
  "-C",
  "--workspace",
  "-w",
  "--loglevel",
  "--registry",
  "--userconfig",
  "--globalconfig",
  "--cache",
  "--location",
  "--otp",
  "--tag",
]);

const PNPM_BUN_VALUE_FLAGS = new Set([
  "--dir",
  "-C",
  "--filter",
  "-F",
  "--cwd",
]);

const DOCKER_GLOBAL_VALUE_FLAGS = new Set([
  "--context",
  "-c",
  "--host",
  "-H",
  "--config",
  "--log-level",
  "-l",
  "--tlscacert",
  "--tlscert",
  "--tlskey",
]);

function stripInlineYamlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Detects YAML anchor/alias expansion bombs (including numeric `&0`/`*0` and
 * single-anchor >=50 alias fanout bombs) while skipping indented block-scalar bodies.
 */
export function detectYamlAliasBomb(yamlText: string): boolean {
  let anchors = 0;
  let aliases = 0;
  let inBlockScalar = false;
  let blockMinIndent = 0;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (inBlockScalar) {
      if (trimmed.length === 0) continue;
      const indent = rawLine.length - rawLine.trimStart().length;
      if (indent >= blockMinIndent) continue;
      inBlockScalar = false;
    }
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    const effective = stripInlineYamlComment(rawLine);

    const anchorMatches = effective.match(ANCHOR_RE);
    if (anchorMatches) anchors += anchorMatches.length;
    const aliasMatches = effective.match(ALIAS_RE);
    if (aliasMatches) aliases += aliasMatches.length;

    if (BLOCK_SCALAR_HEADER_RE.test(effective.trimEnd())) {
      inBlockScalar = true;
      blockMinIndent = indent + 1;
    }
  }

  return (
    (anchors >= 2 && aliases >= 6) ||
    (anchors >= 1 && aliases >= 50) ||
    anchors >= 50
  );
}

export function findLineNumber(
  lines: readonly string[],
  matcher: string | RegExp,
  startIndex = 0,
): number {
  for (let i = Math.max(0, startIndex); i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (typeof matcher === "string") {
      if (line.includes(matcher)) return i + 1;
    } else if (matcher.test(line)) {
      return i + 1;
    }
  }
  return 1;
}

function normalizeExprPropertyAccess(expr: string): string {
  return expr.replace(/\[\s*(['"])([A-Za-z0-9_]+)\1\s*\]/g, ".$2");
}

function findSubcommand(
  tokens: readonly string[],
  valueFlags: ReadonlySet<string>,
): { subcmd: string | undefined; subcmdIndex: number } {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    if (tok === "--") {
      return { subcmd: tokens[i + 1], subcmdIndex: i + 1 };
    }
    if (tok.startsWith("-")) {
      if (!tok.includes("=") && valueFlags.has(tok)) i += 1;
      continue;
    }
    return { subcmd: tok, subcmdIndex: i };
  }
  return { subcmd: undefined, subcmdIndex: -1 };
}

function hasValidIgnoreScriptsFlag(tokens: readonly string[]): boolean {
  let hasEnabled = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = (tokens[i] ?? "").toLowerCase();
    if (
      tok === "--no-ignore-scripts" ||
      /^--ignore-scripts=(?:false|0|no)$/.test(tok)
    ) {
      return false;
    }
    if (tok === "--ignore-scripts" || tok === "--ignore-scripts=true") {
      hasEnabled = true;
    }
  }
  return hasEnabled;
}

function hasYarnSkipBuildFlag(tokens: readonly string[]): boolean {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    if (tok === "--mode=skip-build") return true;
    if (tok === "--mode" && tokens[i + 1] === "skip-build") return true;
  }
  return false;
}

function findMissingDockerHardeningFlags(
  tokens: readonly string[],
  runIndex: number,
): string[] {
  let hasUser = false;
  let hasCapDropAll = false;
  let hasNoNewPrivs = false;

  for (let i = runIndex + 1; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    const next = tokens[i + 1] ?? "";
    if ((tok === "--user" && next.length > 0) || /^--user=.+$/.test(tok)) {
      hasUser = true;
    }
    if (
      /^--cap-drop=ALL$/i.test(tok) ||
      (tok === "--cap-drop" && /^ALL$/i.test(next))
    ) {
      hasCapDropAll = true;
    }
    if (
      /^--security-opt=no-new-privileges(?::true)?$/.test(tok) ||
      (tok === "--security-opt" && /^no-new-privileges(?::true)?$/.test(next))
    ) {
      hasNoNewPrivs = true;
    }
  }

  const missing: string[] = [];
  if (!hasUser) missing.push("--user");
  if (!hasCapDropAll) missing.push("--cap-drop=ALL");
  if (!hasNoNewPrivs) missing.push("--security-opt=no-new-privileges");
  return missing;
}

export interface RunScriptAuditState {
  hasNpmAudit: boolean;
  npmAuditLine: number;
  hasNpmAuditSignatures: boolean;
}

/**
 * Evaluates a step's `run:` script against `WF05`, `WF07` (tracking), `WF09`,
 * and `WF10` (docker run hardening).
 */
export function inspectStepRunScript(
  runScript: string,
  scope: string,
  filePath: string,
  lines: readonly string[],
  violations: SecurityViolation[],
  auditState: RunScriptAuditState,
): void {
  GH_EXPR_RE.lastIndex = 0;
  let exprMatch: RegExpExecArray | null = GH_EXPR_RE.exec(runScript);
  while (exprMatch !== null) {
    const normalizedExpr = normalizeExprPropertyAccess(exprMatch[1] ?? "");
    if (UNTRUSTED_EXPR_RE.test(normalizedExpr)) {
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

  for (const seg of splitShellSegments(runScript)) {
    const cmd = stripLeadingEnvAssignments(seg);
    if (cmd.length === 0) continue;

    const tokens = tokenizeShellCommand(cmd);
    const bin = tokens[0];
    if (!bin || bin === "echo" || bin === "printf" || bin === ":") continue;

    if (bin === "npm") {
      const { subcmd, subcmdIndex } = findSubcommand(tokens, NPM_VALUE_FLAGS);
      if (subcmd === "ci" || subcmd === "install" || subcmd === "i") {
        if (!hasValidIgnoreScriptsFlag(tokens)) {
          violations.push({
            rule: "WF05_UNSAFE_INSTALL",
            file: filePath,
            line: findLineNumber(lines, /\bnpm\b/),
            message: `Unsafe npm ${subcmd} without valid '--ignore-scripts' at ${scope}`,
            remediation:
              "Always pass '--ignore-scripts' (not '=false') to npm ci / npm install",
          });
        }
      } else if (subcmd === "audit") {
        const auditArgs = tokens.slice(subcmdIndex + 1);
        if (auditArgs.includes("signatures")) {
          auditState.hasNpmAuditSignatures = true;
        } else {
          auditState.hasNpmAudit = true;
          auditState.npmAuditLine = findLineNumber(lines, /\bnpm\b.*\baudit\b/);
        }
      }
    } else if (bin === "pnpm" || bin === "bun") {
      const { subcmd } = findSubcommand(tokens, PNPM_BUN_VALUE_FLAGS);
      if (
        (subcmd === "install" || subcmd === "i" || subcmd === "add") &&
        !hasValidIgnoreScriptsFlag(tokens)
      ) {
        violations.push({
          rule: "WF05_UNSAFE_INSTALL",
          file: filePath,
          line: findLineNumber(lines, new RegExp(`\\b${bin}\\b`)),
          message: `Unsafe ${bin} ${subcmd} without valid '--ignore-scripts' at ${scope}`,
          remediation:
            "Always pass '--ignore-scripts' to pnpm/bun install commands",
        });
      }
    } else if (bin === "yarn") {
      const { subcmd } = findSubcommand(tokens, new Set(["--cwd"]));
      if (
        (subcmd === "install" || subcmd === "add") &&
        !hasYarnSkipBuildFlag(tokens)
      ) {
        violations.push({
          rule: "WF05_UNSAFE_INSTALL",
          file: filePath,
          line: findLineNumber(lines, /\byarn\b/),
          message: `Unsafe yarn ${subcmd} without '--mode=skip-build' at ${scope}`,
          remediation: "Pass '--mode=skip-build' to yarn install commands",
        });
      }
    } else if (bin === "docker") {
      const { subcmd, subcmdIndex } = findSubcommand(
        tokens,
        DOCKER_GLOBAL_VALUE_FLAGS,
      );
      if (subcmd === "run") {
        const missingFlags = findMissingDockerHardeningFlags(
          tokens,
          subcmdIndex,
        );
        if (missingFlags.length > 0) {
          violations.push({
            rule: "WF10_CONTAINER_OR_UNICODE",
            file: filePath,
            line: findLineNumber(lines, /\bdocker\b/),
            message: `Unhardened 'docker run' at ${scope} missing required flag(s): ${missingFlags.join(", ")}`,
            remediation:
              "Add --user, --cap-drop=ALL, and --security-opt=no-new-privileges:true to every docker run invocation",
          });
        }
      }
    }
  }
}
