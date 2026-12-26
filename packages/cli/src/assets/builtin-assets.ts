import type { SkillCatalogEntry } from "@ecc-github-agents/core";

export const BUILTIN_AGENT_PROMPTS: Readonly<Record<string, string>> = Object.freeze({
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

export const BUILTIN_SKILL_CATALOG: readonly SkillCatalogEntry[] = Object.freeze([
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

export const BUILTIN_STACK_RULES: Readonly<Record<string, string>> = Object.freeze({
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
