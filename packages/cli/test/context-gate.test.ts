import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  CliError,
  ContextGate,
  ContextGateExceededError,
  EccAssetLoader,
  estimateTokens,
} from "../dist/index.js";
import { createTempDir, removeTempDir } from "./helpers/stub-server.ts";

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    removeTempDir(dir);
  }
});

describe("EccAssetLoader & ContextGate", () => {
  it("falls back cleanly when ECC_ASSETS_DIR is unset or empty (EC-01)", () => {
    const logs: string[] = [];
    const loader = new EccAssetLoader({
      logger: {
        debug: () => {},
        info: (e) => logs.push(e),
        warn: () => {},
        error: () => {},
        critical: () => {},
      },
    });
    assert.equal(loader.usingFallback, true);
    assert.deepEqual(logs, ["ecc_assets_fallback"]);

    const prompt = loader.loadAgentPrompt("planner");
    assert.equal(prompt.source, "builtin");
    assert.ok(prompt.content.includes("Planner"));

    const routed = loader.routeSkillsForContext(
      "typescript strict mode node zod tdd test review",
    );
    assert.ok(routed.routedSkills.length >= 1);
    assert.ok(routed.estimatedTokens <= 8000);
  });

  it("loads custom ECC_ASSETS_DIR agents, manifests, skills, rules and ignores symlinks", () => {
    const dir = createTempDir("ecc-assets-");
    tempDirs.push(dir);
    const outsideFile = path.join(createTempDir("ecc-outside-"), "secret.md");
    tempDirs.push(path.dirname(outsideFile));
    fs.writeFileSync(outsideFile, "OUTSIDE SECRET", "utf8");

    fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
    fs.mkdirSync(path.join(dir, "skills", "custom-ts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "rules", "typescript"), { recursive: true });
    fs.mkdirSync(path.join(dir, "manifests", "context-profiles"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(dir, "manifests", "context-packs"), {
      recursive: true,
    });

    fs.writeFileSync(
      path.join(dir, "agents", "planner.md"),
      "CUSTOM PLANNER PROMPT",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "skills", "custom-ts", "SKILL.md"),
      "Custom TypeScript strict skill guidance for zod and tdd",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "rules", "typescript", "strict.md"),
      "Always enable strict mode.",
      "utf8",
    );
    fs.symlinkSync(
      outsideFile,
      path.join(dir, "rules", "typescript", "escape.md"),
    );
    fs.writeFileSync(
      path.join(dir, "manifests", "context-profiles", "lean@1.json"), // sanitize-allow
      JSON.stringify({ maxTokens: 6000, maxContextBytes: 24000, maxSelected: 5 }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "manifests", "context-packs", "skill-triggers@1.json"), // sanitize-allow
      JSON.stringify({
        skills: [
          {
            id: "custom-ts",
            name: "Custom TS",
            tags: ["typescript", "zod", "tdd"],
            anchorTerms: ["typescript", "zod"],
          },
        ],
      }),
      "utf8",
    );

    const loader = new EccAssetLoader({ assetsDir: dir });
    assert.equal(loader.usingFallback, false);
    assert.equal(loader.loadAgentPrompt("planner").content, "CUSTOM PLANNER PROMPT");
    assert.equal(loader.loadAgentPrompt("planner").source, "assets");
    assert.equal(loader.loadLeanProfile().maxTokens, 6000);

    const rules = loader.loadRulesForStacks(["typescript"]);
    assert.equal(rules.length, 1);
    assert.equal(rules[0]?.content, "Always enable strict mode.");

    const catalog = loader.loadSkillCatalog();
    assert.ok(catalog.some((s) => s.id === "custom-ts"));
  });

  it("enforces ContextGate thresholds at <90%, 90%, and 96% (EC-05)", () => {
    const gateEnforce = new ContextGate({ mode: "enforce", maxTokens: 100 });
    assert.equal(estimateTokens("abcd"), 1);

    const allow = gateEnforce.evaluate([
      { id: "a", content: "x".repeat(200), priority: "high" },
    ]);
    assert.equal(allow.action, "allow");
    assert.equal(allow.warning, false);

    const trimmed = gateEnforce.evaluate([
      { id: "high", content: "x".repeat(280), priority: "high" },
      { id: "low", content: "y".repeat(88), priority: "low" },
    ]);
    assert.equal(trimmed.action, "trim");
    assert.equal(trimmed.warning, true);
    assert.deepEqual(trimmed.trimmedIds, ["low"]);
    assert.equal(trimmed.segments.length, 1);

    assert.throws(
      () =>
        gateEnforce.evaluate([
          { id: "huge", content: "z".repeat(400), priority: "high" },
        ]),
      (err: unknown) =>
        err instanceof ContextGateExceededError && err.exitCode === 2,
    );

    const gateWarn = new ContextGate({ mode: "warn", maxTokens: 100 });
    const warnResult = gateWarn.evaluate([
      { id: "high", content: "x".repeat(300), priority: "high" },
      { id: "low", content: "y".repeat(120), priority: "low" },
    ]);
    assert.equal(warnResult.action, "warn_over_limit");
    assert.equal(warnResult.warning, true);
    assert.deepEqual(warnResult.trimmedIds, ["low"]);

    const medTrim = gateEnforce.evaluate([
      { id: "high", content: "x".repeat(280), priority: "high" },
      { id: "med", content: "m".repeat(88), priority: "medium" },
    ]);
    assert.equal(medTrim.action, "trim");
    assert.deepEqual(medTrim.trimmedIds, ["med"]);
  });

  it("handles asset edge cases: invalid agent slug, skills scan without trigger manifest, malformed lean profile, and unmatched query", () => {
    const dir = createTempDir("ecc-assets-edge-");
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, "skills", "solo-skill"), { recursive: true });
    fs.mkdirSync(path.join(dir, "manifests", "context-profiles"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(dir, "custom-rules", "node_modules"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(dir, "skills", "solo-skill", "SKILL.md"),
      "Solo skill instructions\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "manifests", "context-profiles", "lean@1.json"), // sanitize-allow
      "{not-json",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "custom-rules", "node_modules", "skip.md"),
      "SHOULD BE IGNORED",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "custom-rules", "keep.md"),
      "KEEP THIS RULE",
      "utf8",
    );

    const loader = new EccAssetLoader({ assetsDir: dir });
    assert.throws(
      () => loader.loadAgentPrompt("../evil"),
      (err: unknown) => err instanceof CliError && err.code === "INVALID_AGENT",
    );
    assert.equal(loader.loadLeanProfile().maxTokens, 8000);
    assert.ok(loader.loadSkillCatalog().some((s) => s.id === "solo-skill"));

    const rules = loader.loadRulesForStacks([], path.join(dir, "custom-rules"));
    assert.equal(rules.length, 1);
    assert.equal(rules[0]?.content, "KEEP THIS RULE");

    const emptyRoute = loader.routeSkillsForContext("hi");
    assert.deepEqual(emptyRoute.routedSkills, []);
    assert.equal(emptyRoute.contextText, "");

    const missingLoader = new EccAssetLoader({
      assetsDir: path.join(dir, "does-not-exist"),
      logger: {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
        critical: () => {},
      },
    });
    assert.equal(missingLoader.usingFallback, true);
    assert.equal(missingLoader.loadAgentPrompt("custom-agent").source, "builtin");
    const builtinRules = missingLoader.loadRulesForStacks([
      "python",
      "golang",
      "docker",
    ]);
    assert.equal(builtinRules.length, 4);
  });
});
