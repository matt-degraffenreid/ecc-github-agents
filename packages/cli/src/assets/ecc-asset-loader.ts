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
import {
  BUILTIN_AGENT_PROMPTS,
  BUILTIN_SKILL_CATALOG,
  BUILTIN_STACK_RULES,
} from "./builtin-assets.js";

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
export const MAX_TOTAL_RULES_BYTES = 64 * 1024;
const MAX_RULE_FILES = 24;
const MAX_SKILL_FILES = 400;
const LEAN_PROFILE_MANIFEST = "lean@1.json"; // sanitize-allow: versioned ECC manifest filename, not an email
const SKILL_TRIGGERS_MANIFEST = "skill-triggers@1.json"; // sanitize-allow: versioned ECC manifest filename, not an email
const SKIP_RULE_WALK_DIRS = new Set([
  ".git",
  ".github",
  "node_modules",
  "dist",
  "coverage",
  ".ecc-ledger",
  ".tmp",
  "tmp",
  "docs",
  "fixtures",
  "packages",
  "tests",
  "test",
  "__tests__",
  "actions",
  "templates",
]);
const NON_RULE_FILENAMES = new Set([
  "readme.md",
  "changelog.md",
  "agents.md",
  "license",
  "license.md",
  "notice",
  "notice.md",
  "security.md",
  "contributing.md",
  "code_of_conduct.md",
]);
const REPO_ROOT_MARKERS = [
  ".git",
  "package.json",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
];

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
    let totalBytes = 0;

    const isSafeDir = (baseDir: string, relSubdir: string): string | null => {
      try {
        const target =
          relSubdir.length === 0
            ? assertPathWithinRoot(baseDir, ".")
            : assertPathWithinRoot(baseDir, relSubdir);
        const st = fs.lstatSync(target);
        return !st.isSymbolicLink() && st.isDirectory() ? target : null;
      } catch {
        return null;
      }
    };

    const collectDir = (baseDir: string, relSubdir: string): void => {
      if (loaded.length >= MAX_RULE_FILES || totalBytes >= MAX_TOTAL_RULES_BYTES) {
        return;
      }
      const targetDir = isSafeDir(baseDir, relSubdir);
      if (!targetDir) {
        return;
      }
      for (const name of fs.readdirSync(targetDir).sort()) {
        if (loaded.length >= MAX_RULE_FILES || totalBytes >= MAX_TOTAL_RULES_BYTES) {
          break;
        }
        const rel = relSubdir.length === 0 ? name : path.join(relSubdir, name);
        let entryPath: string;
        let entryStat: fs.Stats;
        try {
          entryPath = assertPathWithinRoot(baseDir, rel);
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
        const lower = name.toLowerCase();
        if (
          !entryStat.isFile() ||
          !lower.endsWith(".md") ||
          NON_RULE_FILENAMES.has(lower) ||
          entryStat.size > MAX_ASSET_FILE_BYTES
        ) {
          continue;
        }
        const key = `${baseDir}:${rel}`;
        if (seenFiles.has(key)) {
          continue;
        }
        const content = fs.readFileSync(entryPath, "utf8");
        const bytes = Buffer.byteLength(content, "utf8");
        if (totalBytes + bytes > MAX_TOTAL_RULES_BYTES) {
          continue;
        }
        seenFiles.add(key);
        totalBytes += bytes;
        loaded.push({ file: rel.replace(/\\/g, "/"), content });
      }
    };

    const overlayOrder = [...new Set(["common", ...overlays])].filter((o) =>
      AGENT_SLUG_RE.test(o),
    );

    if (customRulesDir) {
      const customRoot = path.resolve(customRulesDir);
      const dedicatedSubdirs = [path.join(".ecc", "rules"), "rules"].filter(
        (sub) => isSafeDir(customRoot, sub) !== null,
      );
      if (dedicatedSubdirs.length > 0) {
        for (const sub of dedicatedSubdirs) {
          for (const overlay of overlayOrder) {
            collectDir(customRoot, path.join(sub, overlay));
          }
          collectDir(customRoot, sub);
        }
      } else {
        const looksLikeRepoRoot = REPO_ROOT_MARKERS.some((marker) => {
          try {
            fs.lstatSync(path.join(customRoot, marker));
            return true;
          } catch {
            return false;
          }
        });
        if (!looksLikeRepoRoot) {
          collectDir(customRoot, "");
        }
      }
    }

    if (this.assetsDir) {
      for (const overlay of overlayOrder) {
        collectDir(this.assetsDir, path.join("rules", overlay));
      }
    }

    if (loaded.length === 0) {
      for (const overlay of overlayOrder) {
        const content = BUILTIN_STACK_RULES[overlay];
        if (!content) {
          continue;
        }
        const bytes = Buffer.byteLength(content, "utf8");
        if (totalBytes + bytes <= MAX_TOTAL_RULES_BYTES) {
          totalBytes += bytes;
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
