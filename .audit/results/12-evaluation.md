# Batch Audit Results: `12-evaluation`

- **Batch ID:** `12-evaluation`
- **Category:** `evaluation` — Evaluation and benchmarking harnesses
- **Project Count:** `19`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 7 | REJECT: 12`

> **Batch Overview:** Zero projects qualify for `ADOPT` under `ecc-github-agents` constraints: 18 of 19 repositories are Python/Jupyter/JSON ecosystems incompatible with our minimal-surface Node 22 pure-ESM monorepo and custom OIDC `/v1/complete` gateway, and the lone TypeScript repository (`vostride/agent-qa`, redirected to `vostride/vostride`) is licensed under non-OSI `FSL-1.1-ALv2` (`LICENSE.md`, `package.json`) and targets Node `>=24` browser/mobile QA. However, **7 repositories** provide high-leverage, verified `ABSORB` mechanisms directly closing Gap 7 (zero review/skeptic/TDD evals and OTel trace diagnostics), Gap 5 (separate verifier isolation and anti-green-fake execution guards), Gap 3 (resumable eval checkpoints and provenance-gated memory promotion), Gap 2 (environment-vs-model failure classification), and Gap 8 (declarative pre-tool approval policies).

---

### Agent Lightning (`microsoft/agent-lightning`)
- **URL:** https://github.com/microsoft/agent-lightning
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python agentic RL policy-training framework (`verl`/GRPO weight optimization over rollouts); wrong paradigm and language stack for a zero-training Node 22 CI/CD agent pipeline.

---

### SWE-bench (`SWE-bench/SWE-bench`)
- **URL:** https://github.com/SWE-bench/SWE-bench
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three concrete verification and grading mechanisms: (1) `FAIL_TO_PASS` / `PASS_TO_PASS` patch-grading paired with a positive `SUITE_RAN` non-zero test-execution evidence regex guard so a crashed or 0-test runner can never be mis-scored as all-passing; (2) per-ecosystem deterministic test log parsers (including JS/Mocha/Jest epilogue stripping to prevent stack traces from being parsed as test names); and (3) a post-hoc, read-only, advisory infrastructure-failure classifier (`TIER_ENVIRONMENT` vs. `TIER_AMBIGUOUS`) that separates Docker/OOM/DNS/missing-module faults from bad agent patches without altering the scoring denominator.
- **Where to look:** `swebench/harness/grading.py` (`SUITE_RAN` and `FAIL_TO_PASS`/`PASS_TO_PASS` evaluation), `swebench/harness/infra_failure.py` (`TIER_ENVIRONMENT`, `TIER_AMBIGUOUS`, `INFRA_FAILURE_SIGNATURES`, `classify_logs`), `swebench/harness/log_parsers/javascript.py` (and sibling `python.py`, `go.py`, `rust.py` parsers).
- **Target module/layer in our repo:** `actions/red-proof-gate/red-proof.mjs` (positive non-zero suite execution evidence alongside anti-skip checks), `packages/cli/src/commands/build-fix.ts` and `packages/cli/src/commands/tdd-green.ts` (infra-vs-code failure classification before `computeErrorHash` stall-breaking), and future TDD benchmark grading under `tests/e2e/` / `tests/evals/`.

---

### AgentBench (`THUDM/AgentBench`)
- **URL:** https://github.com/THUDM/AgentBench
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Academic ICLR'24 multi-environment RL benchmark (AlfWorld, DBBench, KnowledgeGraph, OS, WebShop) integrated with AgentRL in Python/Docker Compose; no transferable CI code-review or TDD evaluation pattern.

---

### inspect_ai (`UKGovernmentBEIS/inspect_ai`)
- **URL:** https://github.com/UKGovernmentBEIS/inspect_ai
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Four composable evaluation and safety mechanisms worth porting cleanly to TypeScript (Python 3.11+ stack and custom `/v1/complete` OIDC gateway contract preclude direct `ADOPT`): (1) `cascade()` tiered scoring that executes cheap deterministic/schema/regex scorers first and short-circuits settled samples, invoking expensive LLM judge/skeptic models only on unsettled cases, alongside `f1()` precision/recall + `stderr()` metrics; (2) resumable `eval_set` execution with a persisted manifest and exponential backoff retries so multi-case CI eval runs resume after `402`/rate-limit/timeout failures without re-paying settled samples; (3) declarative glob-based `ApprovalPolicy` matching tool names and serialized argument globs to approver functions; and (4) `ContextVar`-scoped `SandboxLimits` bounding command output and file-read byte sizes.
- **Where to look:** `src/inspect_ai/scorer/_cascade.py`, `src/inspect_ai/scorer/_classification.py`, `src/inspect_ai/_eval/evalset.py`, `src/inspect_ai/_eval/eval_set_manifest.py`, `src/inspect_ai/approval/_policy.py`, `src/inspect_ai/util/_sandbox/limits.py`.
- **Target module/layer in our repo:** `packages/cli/src/commands/verify-findings.ts` and `packages/core/src/review/dedup-verdict.ts` (tiered deterministic-before-skeptic scoring and precision/recall/F1 eval metrics), `packages/cli/src/context/context-gate.ts` and future `tests/evals/` runner (resumable eval manifests & byte limits), and future tool-loop policy checks in `packages/core/src/security/` / `packages/cli/src/config/env.ts` (Gap 1 & Gap 8).

---

### WebArena (`web-arena-x/webarena`)
- **URL:** https://github.com/web-arena-x/webarena
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Self-hosted browser/DOM web-navigation benchmark (812 e-commerce/CMS/forum tasks, superseded per README by AgentLab); wrong domain (GUI browser navigation) and Python stack for headless CI code pipelines.

---

### ClawBench (`TIGER-AI-Lab/ClawBench`)
- **URL:** https://github.com/TIGER-AI-Lab/ClawBench
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Live consumer-website browser-agent benchmark (travel/food/job sites via Chrome extension, screenshots, and video capture); wrong domain and Python ecosystem for headless GitHub Actions code agents.

---

### Terminal-Bench (`harbor-framework/terminal-bench`)
- **URL:** https://github.com/harbor-framework/terminal-bench
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Three directly applicable CI review-eval and anti-cheat patterns: (1) **production-coupled PR review evaluation** (`review-status-eval`) that freezes real PR fixtures plus synthetic edge-case overlays (`cases.json` + `fixtures/`), runs the exact production review prompt and context summarizer unchanged (swapping only the output sink), and validates eval plumbing deterministically via `oracle` (mean `1.0`) and `nop` (mean `0.0`) baselines before spending LLM tokens; (2) **planted-defect rubric regression testing** (`rubric-regression`) packaging minimal `fail-rubric-*` meta-tasks to measure reviewer defect catch rate (recall) per criterion; and (3) **separate verifier container isolation** (`environment_mode = "separate"`), running verification in a fresh image that owns `/tests/*` and mounts only declared artifacts so the coding agent can never read or tamper with grading tests.
- **Where to look:** `scripts/review-status-eval/README.md`, `scripts/review-status-eval/generate.py`, `scripts/review-status-eval/cases.json`, `scripts/rubric-regression/README.md`, `scripts/rubric-regression/generate.py`, `docs/SEPARATE_VERIFIER_CONVERSION.md`, `docs/TASK_REVIEW_AUTOMATION.md`.
- **Target module/layer in our repo:** `packages/cli/src/commands/review-dimension.ts` and `packages/cli/src/commands/verify-findings.ts` (production-coupled frozen-PR eval harness + planted-defect recall suite with oracle/nop plumbing checks under `tests/evals/`), plus `actions/red-proof-gate/red-proof.mjs` and `.github/workflows/reusable-agent-tdd.yml` (separate verifier container owning test files instead of host runner execution in Gap 5).

---

### WebVoyager (`MinorJerry/WebVoyager`)
- **URL:** https://github.com/MinorJerry/WebVoyager
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Stale (last pushed 2024-03-04) Selenium + GPT-4V multimodal browser-agent paper repo requiring raw OpenAI keys; wrong domain (web screenshots) and incompatible with zero-key headless CI.

---

### swe-smith (`SWE-bench/SWE-smith`)
- **URL:** https://github.com/SWE-bench/SWE-smith
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Automated synthetic fault-injection pipeline to bootstrap ground-truth code-review and TDD-repair benchmarks from any existing repository without manual curation: generates candidate breaking patches via procedural AST mutations (`control_flow`, `operations`, `remove` — implemented for JS/Python/Go/etc.; note `procedural/typescript/` is currently only an `__init__.py` stub) and LLM-guided code rewrites (`bug_gen/llm/`), then filters candidates inside isolated containers via `valid.py` to retain only mutations that produce `FAIL_TO_PASS > 0` test failures.
- **Where to look:** `swesmith/bug_gen/procedural/javascript/control_flow.py`, `swesmith/bug_gen/procedural/javascript/operations.py`, `swesmith/bug_gen/procedural/javascript/remove.py`, `swesmith/bug_gen/llm/modify.py`, `swesmith/bug_gen/llm/rewrite.py`, `swesmith/harness/valid.py`, `swesmith/harness/grading.py`.
- **Target module/layer in our repo:** `fixtures/` and a future Node 22 fault-injection eval generator under `scripts/` or `tests/evals/` to synthesize verified breaking diffs for measuring `ecc-ci review-dimension` recall, `verify-findings` false-refutation rate, and `tdd-green`/`build-fix` repair pass rate (Gap 7).

---

### agent-qa (`vostride/agent-qa`)
- **URL:** https://github.com/vostride/agent-qa
- **Category:** `evaluation`
- **SPDX License:** `FSL-1.1-ALv2` *(verified in `LICENSE.md` and `package.json`; GitHub API misreports `Apache-2.0` from root `LICENSE`; repo redirects to `vostride/vostride`)*
- **Primary Language:** `TypeScript`
- **Tier:** `slightly complex`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Clean-room architectural patterns only (`ADOPT` is strictly prohibited due to non-OSI `FSL-1.1-ALv2` license, Node `>=24` engine constraint, and browser/mobile Playwright/Appium scope): (1) **deterministic canonical-JSON cassette record/replay with injected `ReplayClock` and drift computation** so multi-turn agent evals run offline in CI with zero live LLM keys; (2) **cross-family judge panel eligibility** (`judgeFamiliesIntersect`) preventing a model family from grading its own outputs (directly addressing reviewer-vs-skeptic independence); and (3) **provenance-backed memory promotion gates** using append-only observation logs, explicit gate receipts, and lineage folding before promoting `unreviewed` memory entries to trusted context.
- **Where to look:** `packages/eval/src/cassette/cassette.ts`, `packages/eval/src/replay/replay-run.ts`, `packages/eval/src/replay/drift.ts`, `packages/eval/src/judge/panel.ts`, `packages/eval/src/judge/family.ts`, `packages/knowledge-local/src/promotion-gate-input.ts`, `packages/knowledge-local/src/knowledge-containment.ts`.
- **Target module/layer in our repo:** `packages/gateway/src/providers/mock.ts` and `tests/e2e/helpers/harness.mjs` (deterministic cassette record/replay for offline CI evals), `packages/cli/src/commands/verify-findings.ts` (cross-family reviewer/skeptic eligibility check to cut self-confirmation and false refutations), and `packages/cli/src/commands/memory-compact.ts` + `packages/core/src/schemas/index.ts` (replacing hardcoded `trust: "unreviewed"` with receipt-backed memory promotion gates in Gap 3).

---

### inspect_evals (`UKGovernmentBEIS/inspect_evals`)
- **URL:** https://github.com/UKGovernmentBEIS/inspect_evals
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python collection of 200+ third-party benchmark tasks built on `inspect_ai` (with direct `/src` task additions being deprecated in favor of an external register); core composable eval mechanics are already captured via `UKGovernmentBEIS/inspect_ai`.

---

### SWE-Gym (`SWE-Gym/SWE-Gym`)
- **URL:** https://github.com/SWE-Gym/SWE-Gym
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Jupyter Notebook`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** ICML 2025 academic training repository (`scripts/openhands-verifier/*.ipynb`, `scripts/training/`) for fine-tuning SWE models and outcome reward models; no reusable CI evaluation harness for headless Node 22 pipelines.

---

### ARC-AGI-2 (`arcprize/ARC-AGI-2`)
- **URL:** https://github.com/arcprize/ARC-AGI-2
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `None (JSON dataset)`
- **Tier:** `super simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Pure JSON dataset of visual 2D grid abstraction puzzles (`data/` only, zero evaluation code); completely unrelated to software engineering CI/CD agents.

---

### arc-agi-benchmarking (`arcprize/arc-agi-benchmarking`)
- **URL:** https://github.com/arcprize/arc-agi-benchmarking
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Python ARC-AGI grid-puzzle runner requiring raw provider API keys; its retry/rate-limit/circuit-breaker wrappers duplicate `packages/gateway` and its exact-match grid scoring does not transfer to code review or TDD.

---

### VitaBench (`meituan-longcat/vitabench`)
- **URL:** https://github.com/meituan-longcat/vitabench
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Academic ICLR'26 consumer-domain interactive tool-use benchmark (66 mock tools across food delivery, travel, and retail) in Python; wrong domain and stack with no transferable CI code-eval mechanism.

---

### AgencyBench (`GAIR-NLP/AgencyBench`)
- **URL:** https://github.com/GAIR-NLP/AgencyBench
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Academic ACL'26 1M-token benchmark bundle (`AgencyBench-v1/` and `AgencyBench-v2/` scenario scripts); heavy Python academic suite lacking a reusable lightweight CI harness or distinct pattern beyond `inspect_ai` and `letta-evals`.

---

### letta-evals (`letta-ai/letta-evals`)
- **URL:** https://github.com/letta-ai/letta-evals
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:** Compact, declarative `dataset -> target -> extractors -> graders -> reward composition` evaluation contract (Python + Letta server dependency precludes `ADOPT`): decouples trajectory/artifact extraction (`extractors/builtin.py`) from deterministic tool graders and structured-output rubric judges (`ScoreResponse` placing `rationale` before `score`, plus per-criterion `MET`/`UNMET` `checklist` scoring with `MAX_ATTEMPTS = 3` schema-validation retries), then combines multiple graders via composable reward functions such as logical-AND hard gates (`quality_if_ascii` zeroing quality when a hard invariant fails) or weighted averages.
- **Where to look:** `letta_evals/extractors/builtin.py`, `letta_evals/graders/rubric.py`, `letta_evals/graders/scorers.py`, `letta_evals/rewards.py`, `examples/reward-composition/suite.logical-and.yaml`, `examples/reward-composition/suite.weighted-average.yaml`.
- **Target module/layer in our repo:** `packages/core/src/schemas/index.ts` (Zod-validated eval suite, rubric-with-rationale-first, and checklist schemas), `packages/cli/src/commands/review-dimension.ts` and `packages/cli/src/commands/verify-findings.ts` (logical-AND hard gates zeroing review score if secret redaction or never-APPROVE invariants fail), and `packages/cli/src/commands/memory-compact.ts` (future stateful memory retrieval evals in Gap 3 & Gap 7).

---

### SUPER (`allenai/super-benchmark`)
- **URL:** https://github.com/allenai/super-benchmark
- **Category:** `evaluation`
- **SPDX License:** `Apache-2.0`
- **Primary Language:** `Jupyter Notebook`
- **Tier:** `slightly complex`
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Academic EMNLP'24 benchmark for reproducing ML/NLP research GitHub repos via raw OpenAI keys and Modal/Docker; ML-experiment setup domain does not fit Node 22 CI PR-review or TDD pipelines.

---

### TRAIL (`patronus-ai/trail-benchmark`)
- **URL:** https://github.com/patronus-ai/trail-benchmark
- **Category:** `evaluation`
- **SPDX License:** `MIT`
- **Primary Language:** `Python`
- **Tier:** `mostly simple`
- **Verdict:** `ABSORB`
- **Confidence:** `Medium`
- **Pattern / mechanism:** Structured 3-branch, 21-leaf **Agent Execution Trace Error Taxonomy** (`Reasoning Errors` -> Hallucinations / Information Processing / Decision Making / Output Generation; `System Execution Errors` -> Configuration / API Issues / Resource Management; `Planning and Coordination Errors` -> Context Management / Task Management) paired with span-level localization scoring (`location_accuracy` on exact span IDs, `joint_accuracy` on `(span_id, leaf_category)` pairs, and per-category F1) for evaluating automated root-cause localization over OTel-style agent traces.
- **Where to look:** `benchmarking/run_eval.py` (taxonomy tree and JSON error-localization output contract), `benchmarking/calculate_scores.py` (`all_categories`, `normalize_category`, `calculate_metrics` for `location_accuracy`, `joint_accuracy`, and F1).
- **Target module/layer in our repo:** `packages/core/src/logging/structured-logger.ts` and `packages/gateway/src/ledger/jsonl-ledger.ts` (structured error-taxonomy tags once OTel span IDs are added in Gap 7) and `packages/cli/src/commands/build-fix.ts` (categorizing CI/agent failure root causes once real step logs replace job/step-name stubs in Gap 2).

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| Agent Lightning | `microsoft/agent-lightning` | `evaluation` | `REJECT` | Python RL weight-training framework (`verl`/GRPO); wrong paradigm and ecosystem for zero-training Node 22 CI agents. |
| SWE-bench | `SWE-bench/SWE-bench` | `evaluation` | `ABSORB` | Port `SUITE_RAN` anti-green-fake execution guard, JS/polyglot test log parsers, and advisory `infra_failure` classifier into `red-proof-gate`/`build-fix` and TDD evals. |
| AgentBench | `THUDM/AgentBench` | `evaluation` | `REJECT` | Academic ICLR'24 multi-env RL suite (AlfWorld/DB/KG/OS/WebShop) in Python/Docker Compose with no transferable CI review/TDD eval pattern. |
| inspect_ai | `UKGovernmentBEIS/inspect_ai` | `evaluation` | `ABSORB` | Port `cascade()` tiered deterministic-before-LLM scoring, resumable `eval_set` manifests, glob `ApprovalPolicy`, and `SandboxLimits` to TS evals & guards. |
| WebArena | `web-arena-x/webarena` | `evaluation` | `REJECT` | Self-hosted browser/DOM navigation benchmark (superseded by AgentLab); wrong domain and Python stack for headless CI code pipelines. |
| ClawBench | `TIGER-AI-Lab/ClawBench` | `evaluation` | `REJECT` | Live consumer-website browser-agent benchmark (Chrome extension, screenshots, video); wrong domain and Python stack for headless CI code agents. |
| Terminal-Bench | `harbor-framework/terminal-bench` | `evaluation` | `ABSORB` | Port production-coupled frozen-PR eval with oracle/nop plumbing checks, planted-defect rubric regression, and separate verifier container isolation. |
| WebVoyager | `MinorJerry/WebVoyager` | `evaluation` | `REJECT` | Stale (2024) Selenium + GPT-4V multimodal browser-agent paper repo requiring raw OpenAI keys; wrong domain and incompatible with zero-key CI. |
| swe-smith | `SWE-bench/SWE-smith` | `evaluation` | `ABSORB` | Port AST + LLM fault-injection pipeline filtered by containerized `FAIL_TO_PASS > 0` tests to auto-generate ground-truth review/TDD eval fixtures. |
| agent-qa | `vostride/agent-qa` | `evaluation` | `ABSORB` | Disqualified from ADOPT (`FSL-1.1-ALv2`, Node `>=24`, web/mobile QA); clean-room port deterministic cassette replay, cross-family judge panels, and memory promotion gates. |
| inspect_evals | `UKGovernmentBEIS/inspect_evals` | `evaluation` | `REJECT` | Python bundle of 200+ benchmark tasks on `inspect_ai` (migrating to external register); core eval mechanics already absorbed from `inspect_ai`. |
| SWE-Gym | `SWE-Gym/SWE-Gym` | `evaluation` | `REJECT` | ICML 2025 academic training/notebook repo for fine-tuning SWE agents and outcome reward models; no reusable headless CI eval harness. |
| ARC-AGI-2 | `arcprize/ARC-AGI-2` | `evaluation` | `REJECT` | Pure JSON dataset of visual 2D grid abstraction puzzles with zero harness code; unrelated to CI/CD software engineering evaluation. |
| arc-agi-benchmarking | `arcprize/arc-agi-benchmarking` | `evaluation` | `REJECT` | Python ARC-AGI grid runner using raw provider keys; retry/rate-limit logic duplicates `packages/gateway` and scoring is grid-specific. |
| VitaBench | `meituan-longcat/vitabench` | `evaluation` | `REJECT` | Academic ICLR'26 consumer-domain tool-use benchmark (delivery/travel/retail) in Python; wrong domain with no CI review or TDD grading transfer. |
| AgencyBench | `GAIR-NLP/AgencyBench` | `evaluation` | `REJECT` | Academic ACL'26 1M-token scenario script bundle in Python; no lightweight reusable CI harness or distinct pattern beyond `inspect_ai`/`letta-evals`. |
| letta-evals | `letta-ai/letta-evals` | `evaluation` | `ABSORB` | Port declarative extractor/grader/reward-composition pipeline (rationale-first rubric, checklist, logical-AND hard gates) into Zod-backed TS evals. |
| SUPER | `allenai/super-benchmark` | `evaluation` | `REJECT` | Academic EMNLP'24 benchmark for reproducing ML/NLP research GitHub repos via raw OpenAI keys and Modal/Docker; wrong domain for CI code agents. |
| TRAIL | `patronus-ai/trail-benchmark` | `evaluation` | `ABSORB` | Port 3-branch/21-leaf agent trace error taxonomy and span-level `(span_id, category)` joint localization scoring for OTel trace diagnostics and `build-fix`. |
