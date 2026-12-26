import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BM25_DEFAULTS,
  dedupAndSynthesizeVerdict,
  deduplicateFindings,
  detectProjectStacks,
  EXT_TO_AGENT,
  type FindingV1,
  indexDiffRightLines,
  PROJECT_STACK_MAPPINGS,
  REFUTE_MIN_CONFIDENCE,
  ROUTING_POLICY_VERSION,
  selectReviewDimensions,
  selectSkills,
  type SkillCatalogEntry,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_DIFF = fs.readFileSync(
  path.resolve(__dirname, "../../../fixtures/schemas/review-diff.sample.diff"),
  "utf8",
);

describe("Diff indexer & review dimension selector", () => {
  it("exports exact 20 extension keys and indexes RIGHT hunk lines accurately", () => {
    assert.equal(Object.keys(EXT_TO_AGENT).length, 20);
    const index = indexDiffRightLines(SAMPLE_DIFF);
    assert.deepEqual(index["src/auth/verify.ts"], [10, 11, 12, 13, 14, 15]);
    assert.deepEqual(index["migrations/001_init.sql"], [1, 2]);

    const dims = selectReviewDimensions(
      ["src/auth/verify.ts", "scripts/check.py", "migrations/001_init.sql"],
      SAMPLE_DIFF,
    );
    const keys = dims.map((d) => d.key);
    assert.ok(keys.includes("code-quality"));
    assert.ok(keys.includes("python"));
    assert.ok(keys.includes("security"));
    assert.ok(keys.includes("database"));

    const emptyDims = selectReviewDimensions([]);
    assert.equal(emptyDims.length, 1);
    assert.equal(emptyDims[0]?.key, "code-quality");

    // Deleted files (/dev/null) and no-newline markers are ignored cleanly
    const deletedDiff = [
      "diff --git a/old.ts b/old.ts",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-const old = 1;",
      "\\ No newline at end of file",
    ].join("\n");
    assert.deepEqual(indexDiffRightLines(deletedDiff), {});
  });
});

describe("Findings dedup & fail-closed skeptic verdict", () => {
  const highFindingA: FindingV1 = {
    id: "f-1",
    severity: "HIGH",
    file: "src/Auth/Verify.ts",
    line: 12,
    title: "Alg confusion",
    evidence: "jwtVerify(token,   jwks)",
    proof: "HS256 signed with public key bypasses verification",
    dimensions: ["security"],
  };

  const critDuplicateB: FindingV1 = {
    id: "f-2",
    severity: "CRITICAL",
    file: "src/auth/verify.ts",
    line: 12,
    title: "Critical JWT alg confusion",
    evidence: "  jwtVerify(token, jwks) ",
    proof: "Full forged token verified without RS256 pinning",
    fix: "Pass algorithms: ['RS256']",
    dimensions: ["code-quality"],
  };

  const mediumFinding: FindingV1 = {
    id: "f-3",
    severity: "MEDIUM",
    file: "src/util.ts",
    title: "Minor naming issue",
    evidence: "const x = 1",
    dimensions: ["code-quality"],
  };

  it("deduplicates by file::evidence keeping highest severity and union of dimensions", () => {
    const deduped = deduplicateFindings([
      highFindingA,
      critDuplicateB,
      mediumFinding,
    ]);
    assert.equal(deduped.length, 2);
    assert.equal(deduped[0]?.id, "f-2");
    assert.equal(deduped[0]?.severity, "CRITICAL");
    assert.deepEqual(deduped[0]?.dimensions, ["code-quality", "security"]);
  });

  it("keeps confidence 0.79 blocking (fail-closed) and refutes at 0.80", () => {
    assert.equal(REFUTE_MIN_CONFIDENCE, 0.8);

    const stillBlocking = dedupAndSynthesizeVerdict({
      findings: [highFindingA, critDuplicateB, mediumFinding],
      skepticResults: [
        { findingId: "f-2", status: "refuted", confidence: 0.79 },
      ],
      expectedDimensions: ["code-quality", "security"],
      totalCostUsd: 0.04,
    });
    assert.equal(stillBlocking.verdict, "CHANGES_REQUESTED");
    assert.equal(stillBlocking.incomplete, false);
    assert.equal(stillBlocking.blocking.length, 1);
    assert.equal(stillBlocking.advisory.length, 1);
    assert.equal(stillBlocking.stats.refuted, 0);
    assert.equal(stillBlocking.stats.uncertain, 1);

    const refutedClean = dedupAndSynthesizeVerdict({
      findings: [highFindingA, critDuplicateB, mediumFinding],
      skepticResults: [
        { findingId: "f-2", status: "refuted", confidence: 0.8 },
      ],
      expectedDimensions: ["code-quality", "security"],
      totalCostUsd: 0.04,
    });
    assert.equal(refutedClean.verdict, "CLEAN");
    assert.equal(refutedClean.blocking.length, 0);
    assert.equal(refutedClean.stats.refuted, 1);
  });

  it("forces incomplete: true and CHANGES_REQUESTED on missing or failed dimensions and unverified skeptic gaps", () => {
    const missingDimVerdict = dedupAndSynthesizeVerdict({
      findings: [],
      expectedDimensions: ["code-quality", "security"],
      missingDimensions: ["security"],
      totalCostUsd: 0.02,
      error: "Missing artifact for dimension security",
    });
    assert.equal(missingDimVerdict.incomplete, true);
    assert.equal(missingDimVerdict.verdict, "CHANGES_REQUESTED");
    assert.equal(missingDimVerdict.stats.failed, 1);
    assert.match(missingDimVerdict.error ?? "", /security/);

    const missingSkeptic = dedupAndSynthesizeVerdict({
      findings: [highFindingA],
      skepticResults: [],
      expectedDimensions: ["security"],
      totalCostUsd: 0.01,
    });
    assert.equal(missingSkeptic.verdict, "CHANGES_REQUESTED");
    assert.equal(missingSkeptic.stats.unverified, 1);
    assert.equal(missingSkeptic.blocking.length, 1);

    const confirmedAndUnverified = dedupAndSynthesizeVerdict({
      findings: [
        critDuplicateB,
        highFindingA,
        {
          id: "f-high-2",
          severity: "HIGH",
          file: "src/b.ts",
          title: "Unverified bug",
          evidence: "rawSql(input)",
          proof: "Unsanitized SQL concatenation",
          dimensions: ["database"],
        },
      ],
      skepticResults: [
        { findingId: "f-2", status: "confirmed", confidence: 0.95 },
        { findingId: "f-high-2", status: "unverified", confidence: 0.5 },
      ],
      expectedDimensions: ["security", "database"],
      totalCostUsd: 0.03,
    });
    assert.equal(confirmedAndUnverified.stats.confirmed, 1);
    assert.equal(confirmedAndUnverified.stats.unverified, 1);
    assert.equal(confirmedAndUnverified.blocking.length, 2);
  });
});

describe("BM25 lean@1 skill router & project stack detector", () => {
  const catalog: SkillCatalogEntry[] = [
    {
      id: "oidc-security",
      name: "OIDC JWT Security Hardening",
      tags: ["oidc", "jwt", "rs256", "security", "gateway"],
      anchorTerms: ["oidc", "jwt", "rs256"],
      description: "Verify RS256 JWKS signatures and allowlists",
      bytes: 4000,
    },
    {
      id: "tdd-workflow",
      name: "Strict TDD Red Green Refactor",
      tags: ["tdd", "testing", "coverage", "typescript"],
      anchorTerms: ["tdd", "testing", "coverage"],
      description: "Enforce failing RED test proof before GREEN implementation",
      bytes: 4000,
    },
    {
      id: "python-django",
      name: "Django Migration Patterns",
      tags: ["python", "django", "migrations"],
      anchorTerms: ["django", "migrations"],
      description: "Safe zero-downtime Django database schema migrations",
      bytes: 4000,
    },
  ];

  it("enforces ROUTING_POLICY_VERSION=13, MIN_TERMS=3, AUTO_ADMIT_MIN_BM25=20, and MAX_CONTEXT_BYTES", () => {
    assert.equal(ROUTING_POLICY_VERSION, 13);
    assert.equal(BM25_DEFAULTS.MIN_TERMS, 3);
    assert.equal(BM25_DEFAULTS.AUTO_ADMIT_MIN_BM25, 20);
    assert.equal(BM25_DEFAULTS.MAX_CONTEXT_BYTES, 32000);

    // Fewer than 3 unique non-stopword terms -> []
    assert.deepEqual(selectSkills("oidc jwt", catalog), []);

    // Strong match -> selected deterministically
    const selected = selectSkills(
      "harden oidc jwt rs256 gateway security verification",
      catalog,
    );
    assert.equal(selected.length, 1);
    assert.equal(selected[0]?.entry.id, "oidc-security");
    assert.ok((selected[0]?.score ?? 0) >= BM25_DEFAULTS.AUTO_ADMIT_MIN_BM25);

    // Byte budget cap prevents exceeding maxContextBytes
    const tightCap = selectSkills(
      "harden oidc jwt rs256 gateway security verification",
      catalog,
      { maxContextBytes: 1000 },
    );
    assert.equal(tightCap.length, 0);

    // Margin pruning & maxSelected cap & derived byte size
    const multiCatalog: SkillCatalogEntry[] = [
      ...catalog,
      {
        id: "oidc-jwt-extra",
        name: "OIDC JWT Extra",
        tags: ["oidc", "jwt", "rs256"],
        description: "Supplemental OIDC JWT guidance",
      },
      {
        id: "security-light",
        name: "General Security Checklist",
        tags: ["security"],
        description: "High-level security overview",
      },
    ];
    const capped = selectSkills(
      "harden oidc jwt rs256 gateway security verification",
      multiCatalog,
      { maxSelected: 1 },
    );
    assert.equal(capped.length, 1);
    assert.ok(capped[0] !== undefined && capped[0].bytes > 0);
  });

  it("detects project stacks deterministically from files and manifest contents", () => {
    assert.ok(PROJECT_STACK_MAPPINGS.length >= 20);

    const detected = detectProjectStacks(
      [
        "package.json",
        "tsconfig.base.json",
        "src/App.tsx",
        "backend/pyproject.toml",
        "docker/Dockerfile.ecc-ci",
        "cmd/server/main.go",
      ],
      {
        "package.json": '{"dependencies": {"react": "^19.0.0"}}',
        "backend/pyproject.toml": 'dependencies = ["fastapi>=0.115"]',
      },
    );

    const stackNames = detected.map((d) => d.stack);
    assert.ok(stackNames.includes("typescript"));
    assert.ok(stackNames.includes("javascript"));
    assert.ok(stackNames.includes("react"));
    assert.ok(stackNames.includes("python"));
    assert.ok(stackNames.includes("fastapi"));
    assert.ok(stackNames.includes("docker-k8s"));
    assert.ok(stackNames.includes("go"));
  });
});
