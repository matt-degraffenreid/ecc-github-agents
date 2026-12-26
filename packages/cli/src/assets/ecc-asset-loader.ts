import fs from "node:fs";
import path from "node:path";
import {
  assertPathWithinRoot,
  BM25_DEFAULTS,
  createLogger,
  type ScoredSkill,
  selectSkills,
  type SkillCatalogEntry,
  type StructuredLogger,
} from "@ecc-github-agents/core";
import type { ContextGateMode } from "../config/env.js";
import { ContextGate, type ContextSegment, estimateTokens } from "../context/context-gate.js";
import { CliError } from "../errors.js";

export interface LeanProfile {
  maxTokens: number;
  maxContextBytes: number;
  maxSelected: number;
}

export interface LoadedPrompt {
  content: string;
  source: "assets" | "builtin";
}

export interface LoadedRule {
  file: string;
  content: string;
}

export interface EccAssetLoaderOptions {
  assetsDir?: string;
  logger?: StructuredLogger;
}

const DEFAULT_LEAN_PROFILE: LeanProfile = Object.freeze({
  maxTokens: 8000,
  maxContextBytes: BM25_DEFAULTS.MAX_CONTEXT_BYTES,
  maxSelected: BM25_DEFAULTS.MAX_SELECTED,
});

const AGENT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_ASSET_FILE_BYTES = 64 * 1024;
const MAX_RULE_FILES = 24;
const MAX_SKILL_FILES = 400;
const LEAN_PROFILE_MANIFEST = "lean@1.json"; // sanitize-allow: versioned ECC manifest filename, not an email
const SKILL_TRIGGERS_MANIFEST = "skill-triggers@1.json"; // sanitize-allow: versioned ECC manifest filename, not an email
const SKIP_RULE_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".ecc-ledger",
  ".tmp",
  "tmp",
]);

const BUILTIN_AGENT_PROMPTS: Readonly<Record<string, string>> = Object.freeze({
  planner:
    "You are the ECC Planner agent. Produce a concise, verifiable implementation plan with blastRadiusTier, classification, completenessScore, and recommendedAgents.",
  "tdd-guide":
    "You are the ECC TDD Guide agent. Follow strict Red-Green-Refactor discipline with zero skipped tests and zero config weakening.",
  "build-error-resolver":
    "You are the ECC Build Error Resolver agent. Produce minimal, root-cause fixes without disabling linters, tests, or type checks.",
  "code-reviewer":
    "You are the ECC Code Reviewer agent. Operate strictly read-only with zero tool execution. Every CRITICAL or HIGH finding MUST include a non-empty proof.",
  "security-reviewer":
    "You are the ECC Security Reviewer agent. Identify injection, auth bypass, path traversal, secret leaks, and workflow vulnerabilities with concrete proof.",
  "database-reviewer":
    "You are the ECC Database Reviewer agent. Inspect schema changes, queries, transactions, and migrations with concrete proof.",
  "review-skeptic":
    "You are the ECC Review Skeptic agent. Independently verify each CRITICAL/HIGH finding against the diff. Only refute with high confidence (>= 0.8) and clear evidence.",
  "memory-observer":
    "You are the ECC Memory Observer agent. Extract durable team lessons using ecc.memory.v1 schema with trust: unreviewed and zero secrets or BiDi characters.",
});

const BUILTIN_SKILL_CATALOG: readonly SkillCatalogEntry[] = Object.freeze([
  {
    id: "typescript-strict-tdd",
    name: "TypeScript Strict TDD",
    description:
      "Node 22 ESM TypeScript strict mode, Zod validation, unit testing, and Red-Green-Refactor discipline.",
    tags: ["typescript", "javascript", "node", "esm", "zod", "tdd", "test"],
    anchorTerms: ["typescript", "ts", "node", "zod", "tdd", "esm"],
    content:
      "Enforce strict TypeScript compilation, explicit NodeNext .js imports, Zod input validation, and Red-before-Green unit tests.",
  },
  {
    id: "security-hardening",
    name: "Security Hardening & Zero-Trust CI",
    description:
      "OIDC authentication, secret redaction, path traversal guards, symlink prevention, and GitHub Actions security.",
    tags: ["security", "oidc", "jwt", "auth", "secret", "path", "workflow", "ci"],
    anchorTerms: ["security", "oidc", "jwt", "auth", "secret", "workflow", "traversal"],
    content:
      "Enforce least-privilege permissions, SHA-pinned actions, outbound secret redaction, symlink checks, and fail-closed validation.",
  },
  {
    id: "python-engineering",
    name: "Python Engineering & Testing",
    description: "Python typing, pytest verification, FastAPI/Django backend patterns.",
    tags: ["python", "pytest", "fastapi", "django", "typing"],
    anchorTerms: ["python", "pytest", "fastapi", "django"],
    content:
      "Use explicit type hints, isolated pytest fixtures, and safe subprocess execution without shell=True.",
  },
  {
    id: "golang-engineering",
    name: "Go Engineering & Concurrency",
    description: "Idiomatic Go modules, error wrapping, context cancellation, and table-driven tests.",
    tags: ["go", "golang", "concurrency", "testing"],
    anchorTerms: ["go", "golang", "goroutine"],
    content:
      "Check all returned errors, propagate context.Context, and write deterministic table-driven tests without t.Skip.",
  },
  {
    id: "database-migrations",
    name: "Database & Migration Safety",
    description: "Parameterized SQL queries, backwards-compatible schema migrations, and indexing.",
    tags: ["sql", "database", "postgres", "migration", "schema"],
    anchorTerms: ["sql", "database", "migration", "postgres", "schema"],
    content:
      "Always parameterize queries, avoid destructive lock-heavy migrations without safeguards, and verify rollback paths.",
  },
  {
    id: "container-hardening",
    name: "Immutable Non-Root Containers",
    description: "Multi-stage Docker builds, non-root UID, read-only rootfs, and capability drops.",
    tags: ["docker", "container", "oci", "kubernetes", "non-root"],
    anchorTerms: ["docker", "dockerfile", "container", "oci", "kubernetes"],
    content:
      "Use multi-stage builds, run as non-root user, drop ALL Linux capabilities, and verify read-only root filesystem compatibility.",
  },
]);

const BUILTIN_STACK_RULES: Readonly<Record<string, string>> = Object.freeze({
  common:
    "Enforce strict input validation, zero hardcoded secrets, zero BiDi/control characters, zero skipped tests, and deterministic error handling.",
  typescript:
    "Use strict TypeScript with noUncheckedIndexedAccess, explicit ESM .js extensions, and Zod schema validation at trust boundaries.",
  python:
    "Enforce explicit typing, avoid shell=True in subprocess calls, and validate all external payloads.",
  golang:
    "Wrap and check every error, propagate context, and avoid global mutable state.",
  docker:
    "Use non-root users, cap-drop ALL, no-new-privileges, and digest-pinned base images.",
});

function readBoundedSafeText(rootDir: string, relPath: string): string | null {
  let absPath: string;
  try {
    absPath = assertPathWithinRoot(rootDir, relPath);
  } catch {
    return null;
  }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absPath);
  } catch {
    return null;
  }

  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_ASSET_FILE_BYTES) {
    return null;
  }
  return fs.readFileSync(absPath, "utf8");
}

function isUsableAssetsDir(dirPath: string): boolean {
  try {
    const stat = fs.lstatSync(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return false;
    }
    const entries = fs.readdirSync(dirPath);
    return entries.some((name) =>
      ["agents", "skills", "rules", "manifests"].includes(name),
    );
  } catch {
    return false;
  }
}

export class EccAssetLoader {
  readonly assetsDir?: string;
  readonly usingFallback: boolean;
  private readonly logger: StructuredLogger;

  constructor(options: EccAssetLoaderOptions = {}) {
    this.logger =
      options.logger ?? createLogger({ component: "ecc-asset-loader", level: "info" });

    const candidate = options.assetsDir?.trim();
    if (candidate && isUsableAssetsDir(candidate)) {
      this.assetsDir = path.resolve(candidate);
      this.usingFallback = false;
    } else {
      this.usingFallback = true;
      this.logger.info("ecc_assets_fallback", {
        reason: candidate ? "assets_dir_missing_or_empty" : "assets_dir_unset",
      });
    }
  }

  loadAgentPrompt(agentName: string): LoadedPrompt {
    const cleanName = agentName.trim();
    if (!AGENT_SLUG_RE.test(cleanName)) {
      throw new CliError(
        "INVALID_AGENT",
        `Invalid agent identifier "${agentName}"`,
        1,
      );
    }

    if (this.assetsDir) {
      const text = readBoundedSafeText(
        this.assetsDir,
        path.join("agents", `${cleanName}.md`),
      );
      if (text !== null && text.trim().length > 0) {
        return { content: text.trim(), source: "assets" };
      }
    }

    const fallback =
      BUILTIN_AGENT_PROMPTS[cleanName] ??
      `You are the ECC ${cleanName} agent. Follow strict security, determinism, and schema-compliance rules.`;
    return { content: fallback, source: "builtin" };
  }

  loadLeanProfile(): LeanProfile {
    if (this.assetsDir) {
      const raw = readBoundedSafeText(
        this.assetsDir,
        path.join("manifests", "context-profiles", LEAN_PROFILE_MANIFEST),
      );
      if (raw !== null) {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const maxTokens =
            typeof parsed.maxTokens === "number" &&
            Number.isFinite(parsed.maxTokens) &&
            parsed.maxTokens >= 1000
              ? Math.floor(parsed.maxTokens)
              : DEFAULT_LEAN_PROFILE.maxTokens;
          const maxContextBytes =
            typeof parsed.maxContextBytes === "number" &&
            Number.isFinite(parsed.maxContextBytes) &&
            parsed.maxContextBytes >= 4000
              ? Math.floor(parsed.maxContextBytes)
              : Math.min(DEFAULT_LEAN_PROFILE.maxContextBytes, maxTokens * 4);
          const maxSelected =
            typeof parsed.maxSelected === "number" &&
            Number.isFinite(parsed.maxSelected) &&
            parsed.maxSelected >= 1
              ? Math.floor(parsed.maxSelected)
              : DEFAULT_LEAN_PROFILE.maxSelected;
          return { maxTokens, maxContextBytes, maxSelected };
        } catch {
          // Fall back cleanly on invalid manifest JSON
        }
      }
    }
    return { ...DEFAULT_LEAN_PROFILE };
  }

  loadSkillCatalog(): SkillCatalogEntry[] {
    if (!this.assetsDir) {
      return [...BUILTIN_SKILL_CATALOG];
    }

    const catalog: SkillCatalogEntry[] = [];
    const seenIds = new Set<string>();

    // 1. Try versioned skill-triggers manifest in context-packs/
    const triggerRaw = readBoundedSafeText(
      this.assetsDir,
      path.join("manifests", "context-packs", SKILL_TRIGGERS_MANIFEST),
    );
    if (triggerRaw !== null) {
      try {
        const parsed = JSON.parse(triggerRaw) as unknown;
        const list = Array.isArray(parsed)
          ? parsed
          : typeof parsed === "object" &&
              parsed !== null &&
              Array.isArray((parsed as { skills?: unknown }).skills)
            ? ((parsed as { skills: unknown[] }).skills)
            : [];
        for (const item of list) {
          if (typeof item !== "object" || item === null) {
            continue;
          }
          const rec = item as Record<string, unknown>;
          const id = typeof rec.id === "string" ? rec.id.trim() : "";
          const name = typeof rec.name === "string" ? rec.name.trim() : id;
          if (!id || seenIds.has(id)) {
            continue;
          }
          const skillContent =
            readBoundedSafeText(this.assetsDir, path.join("skills", id, "SKILL.md")) ??
            (typeof rec.content === "string" ? rec.content : undefined);
          seenIds.add(id);
          catalog.push({
            id,
            name,
            ...(typeof rec.description === "string"
              ? { description: rec.description }
              : {}),
            ...(Array.isArray(rec.tags)
              ? { tags: rec.tags.filter((t): t is string => typeof t === "string") }
              : {}),
            ...(Array.isArray(rec.anchorTerms)
              ? {
                  anchorTerms: rec.anchorTerms.filter(
                    (t): t is string => typeof t === "string",
                  ),
                }
              : {}),
            ...(skillContent !== undefined ? { content: skillContent } : {}),
          });
        }
      } catch {
        // Ignore malformed trigger manifest and fall through to skills/ scan
      }
    }

    // 2. Scan skills/<name>/SKILL.md safely
    try {
      const skillsRoot = assertPathWithinRoot(this.assetsDir, "skills");
      const stat = fs.lstatSync(skillsRoot);
      if (!stat.isSymbolicLink() && stat.isDirectory()) {
        const dirs = fs.readdirSync(skillsRoot).sort();
        for (const entry of dirs) {
          if (catalog.length >= MAX_SKILL_FILES) {
            break;
          }
          if (seenIds.has(entry) || !AGENT_SLUG_RE.test(entry)) {
            continue;
          }
          const content = readBoundedSafeText(
            this.assetsDir,
            path.join("skills", entry, "SKILL.md"),
          );
          if (content !== null && content.trim().length > 0) {
            seenIds.add(entry);
            catalog.push({
              id: entry,
              name: entry.replace(/[-_]+/g, " "),
              content,
              tags: entry.split(/[-_]+/),
            });
          }
        }
      }
    } catch {
      // Missing skills dir is allowed
    }

    return catalog.length > 0 ? catalog : [...BUILTIN_SKILL_CATALOG];
  }

  loadRulesForStacks(
    overlays: readonly string[],
    customRulesDir?: string,
  ): LoadedRule[] {
    const loaded: LoadedRule[] = [];
    const seenFiles = new Set<string>();

    const collectDir = (baseDir: string, relSubdir: string): void => {
      if (loaded.length >= MAX_RULE_FILES) {
        return;
      }
      let targetDir: string;
      try {
        targetDir =
          relSubdir.length === 0
            ? assertPathWithinRoot(baseDir, ".")
            : assertPathWithinRoot(baseDir, relSubdir);
      } catch {
        return;
      }
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(targetDir);
      } catch {
        return;
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return;
      }

      const entries = fs.readdirSync(targetDir).sort();
      for (const name of entries) {
        if (loaded.length >= MAX_RULE_FILES) {
          break;
        }
        const rel = relSubdir.length === 0 ? name : path.join(relSubdir, name);
        let entryPath: string;
        try {
          entryPath = assertPathWithinRoot(baseDir, rel);
        } catch {
          continue;
        }
        let entryStat: fs.Stats;
        try {
          entryStat = fs.lstatSync(entryPath);
        } catch {
          continue;
        }
        if (entryStat.isSymbolicLink()) {
          continue;
        }
        if (entryStat.isDirectory()) {
          if (!SKIP_RULE_WALK_DIRS.has(name)) {
            collectDir(baseDir, rel);
          }
          continue;
        }
        if (
          entryStat.isFile() &&
          name.toLowerCase().endsWith(".md") &&
          entryStat.size <= MAX_ASSET_FILE_BYTES
        ) {
          const key = `${baseDir}:${rel}`;
          if (!seenFiles.has(key)) {
            seenFiles.add(key);
            loaded.push({
              file: rel.replace(/\\/g, "/"),
              content: fs.readFileSync(entryPath, "utf8"),
            });
          }
        }
      }
    };

    if (customRulesDir) {
      collectDir(path.resolve(customRulesDir), "");
    }

    if (this.assetsDir) {
      const overlaySet = new Set(["common", ...overlays]);
      for (const overlay of overlaySet) {
        if (!AGENT_SLUG_RE.test(overlay)) {
          continue;
        }
        collectDir(this.assetsDir, path.join("rules", overlay));
      }
    }

    if (loaded.length === 0) {
      const overlaySet = new Set(["common", ...overlays]);
      for (const overlay of overlaySet) {
        const content = BUILTIN_STACK_RULES[overlay];
        if (content) {
          loaded.push({ file: `builtin/rules/${overlay}.md`, content });
        }
      }
    }

    return loaded;
  }

  routeSkillsForContext(
    query: string,
    mode: ContextGateMode = "enforce",
  ): {
    routedSkills: ScoredSkill[];
    contextText: string;
    estimatedTokens: number;
    trimmedIds: string[];
  } {
    const profile = this.loadLeanProfile();
    const catalog = this.loadSkillCatalog();
    const routed = selectSkills(query, catalog, {
      maxSelected: profile.maxSelected,
      maxContextBytes: profile.maxContextBytes,
    });

    if (routed.length === 0) {
      return {
        routedSkills: [],
        contextText: "",
        estimatedTokens: 0,
        trimmedIds: [],
      };
    }

    const segments: ContextSegment[] = routed.map((item, idx) => ({
      id: item.entry.id,
      content: `## Skill: ${item.entry.name}\n${item.entry.content ?? item.entry.description ?? ""}`,
      priority: idx === 0 ? "high" : idx < 3 ? "medium" : "low",
    }));

    const gate = new ContextGate({ mode, maxTokens: profile.maxTokens });
    const evaluation = gate.evaluate(segments);
    const keptIds = new Set(evaluation.segments.map((s) => s.id));
    const keptSkills = routed.filter((item) => keptIds.has(item.entry.id));
    const contextText = evaluation.segments.map((s) => s.content).join("\n\n");

    return {
      routedSkills: keptSkills,
      contextText,
      estimatedTokens: estimateTokens(contextText),
      trimmedIds: evaluation.trimmedIds,
    };
  }
}
