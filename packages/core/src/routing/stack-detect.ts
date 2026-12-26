import path from "node:path";

export interface StackMapping {
  readonly stack: string;
  readonly overlays: readonly string[];
  readonly markers: readonly string[];
  readonly extensions: readonly string[];
  readonly contentPatterns?: readonly RegExp[];
}

export interface DetectedStack {
  stack: string;
  overlays: readonly string[];
  matchedBy: readonly string[];
}

export const PROJECT_STACK_MAPPINGS: readonly StackMapping[] = Object.freeze([
  Object.freeze({
    stack: "typescript",
    overlays: Object.freeze(["typescript", "common"]),
    markers: Object.freeze(["tsconfig.json", "tsconfig.base.json"]),
    extensions: Object.freeze([".ts", ".tsx", ".mts", ".cts"]),
  }),
  Object.freeze({
    stack: "javascript",
    overlays: Object.freeze(["typescript", "common"]),
    markers: Object.freeze(["package.json", "jsconfig.json"]),
    extensions: Object.freeze([".js", ".jsx", ".mjs", ".cjs"]),
  }),
  Object.freeze({
    stack: "python",
    overlays: Object.freeze(["python", "common"]),
    markers: Object.freeze([
      "pyproject.toml",
      "requirements.txt",
      "setup.py",
      "setup.cfg",
      "pipfile",
    ]),
    extensions: Object.freeze([".py"]),
  }),
  Object.freeze({
    stack: "go",
    overlays: Object.freeze(["golang", "common"]),
    markers: Object.freeze(["go.mod", "go.sum"]),
    extensions: Object.freeze([".go"]),
  }),
  Object.freeze({
    stack: "rust",
    overlays: Object.freeze(["rust", "common"]),
    markers: Object.freeze(["cargo.toml", "cargo.lock"]),
    extensions: Object.freeze([".rs"]),
  }),
  Object.freeze({
    stack: "java",
    overlays: Object.freeze(["java", "common"]),
    markers: Object.freeze(["pom.xml", "build.gradle"]),
    extensions: Object.freeze([".java"]),
  }),
  Object.freeze({
    stack: "kotlin",
    overlays: Object.freeze(["kotlin", "common"]),
    markers: Object.freeze(["build.gradle.kts"]),
    extensions: Object.freeze([".kt", ".kts"]),
  }),
  Object.freeze({
    stack: "csharp",
    overlays: Object.freeze(["csharp", "common"]),
    markers: Object.freeze(["global.json"]),
    extensions: Object.freeze([".cs", ".csproj", ".sln"]),
  }),
  Object.freeze({
    stack: "fsharp",
    overlays: Object.freeze(["fsharp", "common"]),
    markers: Object.freeze([]),
    extensions: Object.freeze([".fs", ".fsx", ".fsproj"]),
  }),
  Object.freeze({
    stack: "cpp",
    overlays: Object.freeze(["cpp", "common"]),
    markers: Object.freeze(["cmakelists.txt", "meson.build"]),
    extensions: Object.freeze([".cpp", ".cc", ".cxx", ".c", ".h", ".hpp"]),
  }),
  Object.freeze({
    stack: "swift",
    overlays: Object.freeze(["swift", "common"]),
    markers: Object.freeze(["package.swift"]),
    extensions: Object.freeze([".swift"]),
  }),
  Object.freeze({
    stack: "php",
    overlays: Object.freeze(["php", "common"]),
    markers: Object.freeze(["composer.json"]),
    extensions: Object.freeze([".php"]),
  }),
  Object.freeze({
    stack: "ruby",
    overlays: Object.freeze(["ruby", "common"]),
    markers: Object.freeze(["gemfile", "rakefile"]),
    extensions: Object.freeze([".rb"]),
  }),
  Object.freeze({
    stack: "dart-flutter",
    overlays: Object.freeze(["flutter", "common"]),
    markers: Object.freeze(["pubspec.yaml"]),
    extensions: Object.freeze([".dart"]),
  }),
  Object.freeze({
    stack: "react",
    overlays: Object.freeze(["typescript", "react", "common"]),
    markers: Object.freeze(["next.config.js", "next.config.mjs", "next.config.ts"]),
    extensions: Object.freeze([".tsx", ".jsx"]),
    contentPatterns: Object.freeze([/"react"\s*:/i]),
  }),
  Object.freeze({
    stack: "vue",
    overlays: Object.freeze(["typescript", "vue", "common"]),
    markers: Object.freeze(["nuxt.config.ts", "nuxt.config.js", "vue.config.js"]),
    extensions: Object.freeze([".vue"]),
    contentPatterns: Object.freeze([/"vue"\s*:/i]),
  }),
  Object.freeze({
    stack: "angular",
    overlays: Object.freeze(["typescript", "angular", "common"]),
    markers: Object.freeze(["angular.json"]),
    extensions: Object.freeze([]),
    contentPatterns: Object.freeze([/"@angular\/core"\s*:/i]),
  }),
  Object.freeze({
    stack: "django",
    overlays: Object.freeze(["python", "django", "common"]),
    markers: Object.freeze(["manage.py"]),
    extensions: Object.freeze([]),
    contentPatterns: Object.freeze([/\bdjango\b/i]),
  }),
  Object.freeze({
    stack: "fastapi",
    overlays: Object.freeze(["python", "fastapi", "common"]),
    markers: Object.freeze([]),
    extensions: Object.freeze([]),
    contentPatterns: Object.freeze([/\bfastapi\b/i]),
  }),
  Object.freeze({
    stack: "docker-k8s",
    overlays: Object.freeze(["docker", "kubernetes", "common"]),
    markers: Object.freeze([
      "dockerfile",
      "docker-compose.yml",
      "docker-compose.yaml",
      "compose.yml",
      "compose.yaml",
      "chart.yaml",
      "kustomization.yaml",
    ]),
    extensions: Object.freeze([]),
  }),
]);

/**
 * Deterministically maps repository file lists (and optional manifest file contents)
 * to matching ECC project stacks and rule overlays.
 */
export function detectProjectStacks(
  fileList: readonly string[],
  fileContents?: ReadonlyMap<string, string> | Record<string, string>,
): DetectedStack[] {
  const normalizedFiles = fileList.map((f) => f.replace(/\\/g, "/"));
  const contentEntries: Array<[string, string]> = [];
  if (fileContents instanceof Map) {
    for (const entry of fileContents.entries()) {
      contentEntries.push(entry);
    }
  } else if (fileContents !== undefined) {
    for (const entry of Object.entries(fileContents)) {
      contentEntries.push(entry);
    }
  }

  const detected: DetectedStack[] = [];

  for (const mapping of PROJECT_STACK_MAPPINGS) {
    const matchedBy = new Set<string>();

    for (const file of normalizedFiles) {
      const base = path.posix.basename(file).toLowerCase();
      const ext = path.posix.extname(base).toLowerCase();

      if (
        mapping.markers.includes(base) ||
        (mapping.stack === "docker-k8s" && base.startsWith("dockerfile."))
      ) {
        matchedBy.add(`marker:${base}`);
      }
      if (ext.length > 0 && mapping.extensions.includes(ext)) {
        matchedBy.add(`ext:${ext}`);
      }
    }

    if (mapping.contentPatterns && contentEntries.length > 0) {
      for (const [fp, content] of contentEntries) {
        for (const pattern of mapping.contentPatterns) {
          if (pattern.test(content)) {
            matchedBy.add(`content:${path.posix.basename(fp.replace(/\\/g, "/"))}`);
          }
        }
      }
    }

    if (matchedBy.size > 0) {
      detected.push({
        stack: mapping.stack,
        overlays: mapping.overlays,
        matchedBy: [...matchedBy].sort(),
      });
    }
  }

  return detected;
}
