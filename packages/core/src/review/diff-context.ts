import path from "node:path";

/**
 * Exact 20-key language extension to reviewer agent mapping matching ECC `orch-review`.
 */
export const EXT_TO_AGENT: Readonly<Record<string, string>> = Object.freeze({
  ".ts": "code-reviewer",
  ".tsx": "code-reviewer",
  ".js": "code-reviewer",
  ".jsx": "code-reviewer",
  ".mjs": "code-reviewer",
  ".cjs": "code-reviewer",
  ".py": "python-reviewer",
  ".go": "go-reviewer",
  ".rs": "rust-reviewer",
  ".java": "java-reviewer",
  ".kt": "kotlin-reviewer",
  ".cs": "csharp-reviewer",
  ".fs": "fsharp-reviewer",
  ".cpp": "cpp-reviewer",
  ".cc": "cpp-reviewer",
  ".c": "cpp-reviewer",
  ".swift": "swift-reviewer",
  ".php": "php-reviewer",
  ".vue": "code-reviewer",
  ".dart": "flutter-reviewer",
});

export const SECURITY_TRIGGER =
  /(?:auth|oidc|jwt|oauth|token|secret|password|passwd|crypto|cipher|tls|ssl|rbac|permission|policy|cors|csp|csrf|xss|sqli|sanitize|redact|symlink|traversal|docker|dockerfile|\.github\/workflows\/|child_process|spawn|exec|eval\()/i;

export const DB_TRIGGER =
  /(?:\.sql$|migration|schema\.prisma|drizzle|knex|typeorm|sequelize|alembic|postgres|postgresql|mysql|sqlite|spanner|mongodb|\b(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|CREATE\s+INDEX)\b)/i;

export interface ReviewDimension {
  key: string;
  label: string;
  agent: string;
}

const AGENT_DIMENSION_META: Readonly<
  Record<string, { key: string; label: string }>
> = Object.freeze({
  "code-reviewer": { key: "code-quality", label: "Code Quality" },
  "python-reviewer": { key: "python", label: "Python" },
  "go-reviewer": { key: "go", label: "Go" },
  "rust-reviewer": { key: "rust", label: "Rust" },
  "java-reviewer": { key: "java", label: "Java" },
  "kotlin-reviewer": { key: "kotlin", label: "Kotlin" },
  "csharp-reviewer": { key: "csharp", label: "C#" },
  "fsharp-reviewer": { key: "fsharp", label: "F#" },
  "cpp-reviewer": { key: "cpp", label: "C/C++" },
  "swift-reviewer": { key: "swift", label: "Swift" },
  "php-reviewer": { key: "php", label: "PHP" },
  "flutter-reviewer": { key: "dart", label: "Dart/Flutter" },
});

const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parses a unified diff and maps each modified/added file path to the sorted
 * list of valid RIGHT-side (new file) line numbers inside diff hunks.
 */
export function indexDiffRightLines(
  unifiedDiff: string,
): Record<string, number[]> {
  const result: Record<string, Set<number>> = {};
  const lines = unifiedDiff.split(/\r?\n/);

  let currentFile: string | null = null;
  let rightLine = 0;
  let inHunk = false;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      currentFile = null;
      continue;
    }

    if (line.startsWith("+++ ")) {
      inHunk = false;
      const target = line.slice(4).trim();
      if (target === "/dev/null") {
        currentFile = null;
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
      }
      continue;
    }

    if (line.startsWith("--- ")) {
      continue;
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch && currentFile !== null) {
      rightLine = Number.parseInt(hunkMatch[1] ?? "0", 10);
      inHunk = rightLine >= 1;
      if (!result[currentFile]) {
        result[currentFile] = new Set<number>();
      }
      continue;
    }

    if (!inHunk || currentFile === null) {
      continue;
    }

    if (line.startsWith("\\")) {
      // "\ No newline at end of file"
      continue;
    }

    if (line.startsWith("+") || line.startsWith(" ")) {
      if (rightLine >= 1) {
        result[currentFile]?.add(rightLine);
      }
      rightLine += 1;
    } else if (line.startsWith("-")) {
      // Deleted line does not advance RIGHT line number
      continue;
    } else {
      inHunk = false;
    }
  }

  const out: Record<string, number[]> = {};
  for (const [file, lineSet] of Object.entries(result)) {
    if (lineSet.size > 0) {
      out[file] = [...lineSet].sort((a, b) => a - b);
    }
  }
  return out;
}

/**
 * Deterministically selects PR review dimensions from changed file extensions
 * and optional diff content triggers (`SECURITY_TRIGGER`, `DB_TRIGGER`).
 */
export function selectReviewDimensions(
  changedFiles: readonly string[],
  diffText = "",
): ReviewDimension[] {
  const dimensions: ReviewDimension[] = [
    { key: "code-quality", label: "Code Quality", agent: "code-reviewer" },
  ];
  const seenKeys = new Set<string>(["code-quality"]);

  for (const file of changedFiles) {
    const ext = path.posix.extname(file.replace(/\\/g, "/")).toLowerCase();
    const agent = EXT_TO_AGENT[ext];
    if (!agent) {
      continue;
    }
    const meta = AGENT_DIMENSION_META[agent];
    if (meta && !seenKeys.has(meta.key)) {
      seenKeys.add(meta.key);
      dimensions.push({ key: meta.key, label: meta.label, agent });
    }
  }

  const combinedText = `${changedFiles.join("\n")}\n${diffText}`;

  if (SECURITY_TRIGGER.test(combinedText) && !seenKeys.has("security")) {
    seenKeys.add("security");
    dimensions.push({
      key: "security",
      label: "Security",
      agent: "security-reviewer",
    });
  }

  if (DB_TRIGGER.test(combinedText) && !seenKeys.has("database")) {
    seenKeys.add("database");
    dimensions.push({
      key: "database",
      label: "Database",
      agent: "database-reviewer",
    });
  }

  return dimensions;
}
