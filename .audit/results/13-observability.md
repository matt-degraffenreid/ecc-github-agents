# Batch Audit: `13-observability`

- **Batch ID:** `13-observability`
- **Category:** `observability` — Observability and eval-ops
- **Project Count:** `4`
- **Verdict Summary:** `ADOPT: 0 | ABSORB: 3 | REJECT: 1`

> **Pass 1 & Pass 2 Verification Notes:** All 4 repositories were verified live via `gh api` (repository metadata, `LICENSE`/`ee/LICENSE`/`IP_NOTICE`, `docker-compose*`, TypeScript SDK `package.json`, and OTel/eval/pricing source modules). None of the 4 passes the hard `ADOPT` gates for `ecc-github-agents` (pure-JS minimal runtime surface, zero native/WASM bloat, pure permissive OSI license without server/SaaS lock-in, single-container headless CI fit), while 3 provide directly extractable, permissively licensed mechanisms for **Gap 7** (zero OTel tracing, zero evals, hardcoded 3-tier pricing).

---

### Langfuse (`langfuse/langfuse`)

- **URL:** https://github.com/langfuse/langfuse
- **Category:** `observability` — Observability and eval-ops
- **SPDX License:** Mixed Open-Core — `MIT` (core) + proprietary `Langfuse Enterprise License` (`ee/`, `web/src/ee/`, `worker/src/ee/`, `packages/shared/src/server/ee/`; GitHub API reports `NOASSERTION`; separate JS SDK repo `langfuse/langfuse-js` is pure `MIT`)
- **Primary Language:** TypeScript
- **Tier:** `slightly complex` (`slightly complex (tracing + evals platform)`)
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **Conditional Multi-Tier Per-Model Pricing Engine:** Replaces hardcoded 3-tier pricing with regex-matched per-model catalogs (`matchPattern`) and priority-ordered pricing tiers whose conditions evaluate AND-ed rules over token-usage regex sums (e.g., long-context thresholds) and model parameters (e.g., `service_tier`), pricing `input`, `cache_read_input_tokens`, `cache_write_tokens` / `input_cache_creation`, and `output` tokens separately while honoring explicit provider cost overrides when present.
  2. **OTel GenAI Span Normalization & Fail-Closed Eval Sampling Gate:** Normalizes OTel GenAI spans with `completion_start_time` (TTFT), `usage_details`, `cost_details`, and `skills_available`, and bounds online evaluation sampling via deterministic trace-ID sampling with timeout-protected lookups that fall back to last-known rate or `0` (fail-closed) on backend outages.
  *(Why not ADOPT: self-hosting `langfuse/langfuse` requires a 7-service stack in `docker-compose.yml` — `postgres`, `clickhouse`, `redis`, `minio`, `langfuse-web`, `langfuse-worker`, and a Rust `langfuse-ai-gateway` that duplicates our OIDC gateway — plus proprietary `ee/LICENSE` boundaries; emitting vendor-neutral OTLP `gen_ai.*` from `packages/gateway` avoids Langfuse SDK lock-in.)*
- **Where to look:**
  - `packages/shared/src/server/pricing-tiers/calculateModelUsageCosts.ts` (MIT)
  - `packages/shared/src/server/pricing-tiers/matcher.ts` (MIT)
  - `packages/shared/src/server/pricing-tiers/types.ts` (MIT)
  - `worker/src/constants/default-model-prices.json` (MIT)
  - `packages/shared/src/server/otel/attributes.ts` & `packages/shared/src/server/otel/OtelIngestionProcessor.ts` (MIT)
  - `packages/shared/src/server/evals/createProcessingGate.ts` (MIT)
- **Target module/layer in our repo:**
  - `packages/core/src/state/pipeline-state.ts` (replace static 3-tier `MODEL_TIER_PRICING_USD_PER_MTOK` and extend `calculateUsageCostUsd` to per-model conditional tiers + cache-write/read/output token buckets)
  - `packages/core/src/schemas/index.ts` (extend `GatewayUsageSchema` and `StateStoreLedgerRowSchema` with `cacheWriteInputTokens`, `ttftMs`, `traceId`, `spanId`, and `prNumber`)
  - `packages/gateway/src/server-complete.ts` & `packages/gateway/src/ledger/jsonl-ledger.ts` (per-model tiered cost resolution, TTFT capture, and OTel span attribute emission)

---

### MLflow (`mlflow/mlflow`)

- **URL:** https://github.com/mlflow/mlflow
- **Category:** `observability` — Observability and eval-ops
- **SPDX License:** `Apache-2.0` (`LICENSE.txt` verified)
- **Primary Language:** Python (with secondary CJS TypeScript SDK at `libs/typescript/core`)
- **Tier:** `complex` (`complex (full ML + GenAI platform)`)
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **Declarative CI Quality-Gate Criteria DSL & Rate-Limited Eval Harness:** Composable quality-gate expressions (`correctness >= 0.9 AND \`latency/p90\` <= 2`) parsed into immutable `QualityCriteriaRule(scorer_name, aggregation, comparator, threshold)` checks that fail closed if a required metric is missing, paired with a concurrent eval harness that separates predict vs. scorer rate-limiters and distinguishes ground-truth `Expectation`, scored `Feedback`, and `AssessmentError`.
  2. **OTel GenAI SemConv v1.41+ Attribute Translation & Git-Provenance Eval Stamping:** Clean span-kind and token-usage attribute mapping (`gen_ai.operation.name`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, and dual-read `gen_ai.usage.cache_write.input_tokens` with legacy `gen_ai.usage.cache_creation.input_tokens` fallback) plus automatic git provenance extraction (`branch`, `commit`, `dirty`, `repo_url`) to tie eval runs to commits in CI.
  *(Why not ADOPT: MLflow is a heavyweight Python ML/Databricks platform; its TypeScript SDK `libs/typescript/core` (`@mlflow/core@0.5.0`) is CJS-only with no `"type": "module"` or `"exports"` map, pulls in `@databricks/sdk-experimental`, optional `@kubernetes/client-node`, and 9 `@opentelemetry/*` packages, and requires a backing MLflow tracking server.)*
- **Where to look:**
  - `mlflow/genai/evaluation/quality_criteria.py`
  - `mlflow/genai/evaluation/harness.py`
  - `mlflow/tracing/otel/translation/genai_semconv.py`
  - `mlflow/genai/git_versioning/git_info.py`
- **Target module/layer in our repo:**
  - `packages/cli/src/commands/` & `packages/cli/test/` (new offline/CI eval runner gating PR review, planning, and TDD fixtures with declarative `QualityCriteriaRule` thresholds and git SHA provenance)
  - `packages/core/src/logging/structured-logger.ts`, `packages/cli/src/client/gateway-client.ts`, & `packages/gateway/src/server-complete.ts` (canonical OTel `gen_ai.*` span attribute naming and W3C `traceparent` correlation across CLI -> gateway hops)

---

### Opik (`comet-ml/opik`)

- **URL:** https://github.com/comet-ml/opik
- **Category:** `observability` — Observability and eval-ops
- **SPDX License:** `Apache-2.0` (`LICENSE` and `sdks/typescript/package.json` verified; full platform Apache-2.0 with no `ee/` split)
- **Primary Language:** Java (Dropwizard backend `apps/opik-backend`; catalog tag lists `python`, with Python & TypeScript SDKs in `sdks/`)
- **Tier:** `slightly complex` (`slightly complex (tracing + evals platform)`)
- **Verdict:** `ABSORB`
- **Confidence:** `High`
- **Pattern / mechanism:**
  1. **Layered Model Pricing Resolution & Router Alias Attribution (`requestedModel` vs `reportedModel`):** Multi-layer price lookup (`ORGANIZATION` override -> `BUILT_IN` catalog + `model_prices_overrides.json` `alias_of` mappings -> `METADATA` fallback) with explicit `CostSource` provenance and `pricedModelName(requestedModel, reportedModel)` fallback so aliased/routed model IDs do not silently price at `$0`.
  2. **Flake-Tolerant Multi-Run Eval Suites (`runsPerItem` + `passThreshold`) & Failed-Score Exclusion:** `EvaluationEngine` and `TestSuite` `ExecutionPolicy` run each stochastic LLM eval item `N` times against a required pass threshold while flagging judge/infra errors with `scoringFailed: true` so failed scorings are excluded from averages rather than distorting pass rates as `0`, alongside zero-LLM deterministic heuristic scorers (`IsJson`, `ExactMatch`, `RegexMatch`, `Contains`).
  3. **Expanded OTel GenAI Operation & Evaluation Event Mapping:** Maps `gen_ai.operation.name` values (`plan`, `invoke_workflow`, `search_memory`, `create_memory`, `execute_tool`, `chat`) and `gen_ai.evaluation.{name,score.value,score.label,explanation}` events cleanly onto spans.
  *(Why not ADOPT: self-hosting `comet-ml/opik` requires a 10+ service cluster in `deployment/docker-compose/docker-compose.yaml` — `mysql`, `clickhouse`, `zookeeper`, `redis`, `minio`, Java `backend`, `python-backend`, `guardrails-backend`, `frontend`; its TypeScript SDK `sdks/typescript` (`opik@2.5.27`, Apache-2.0, ESM) pulls in 25 direct runtime deps including Vercel AI SDK `ai` + 4 `@ai-sdk/*` providers, `xxhash-wasm` [WASM], `nunjucks`, `node-fetch`, `chalk`/`boxen`/`ora`, and couples `evaluate()`/`evaluateTestSuite()` to a live Opik backend via `OpikClient`/`OpikSingleton`.)*
- **Where to look:**
  - `apps/opik-backend/src/main/java/com/comet/opik/domain/cost/CostService.java`
  - `apps/opik-backend/src/main/resources/model_prices_overrides.json`
  - `sdks/typescript/src/opik/evaluation/engine/EvaluationEngine.ts`
  - `sdks/typescript/src/opik/evaluation/suite/TestSuite.ts` & `sdks/typescript/src/opik/evaluation/suite/evaluateTestSuite.ts`
  - `sdks/typescript/src/opik/evaluation/metrics/heuristics/` (`ExactMatch.ts`, `IsJson.ts`, `RegexMatch.ts`, `Contains.ts`)
  - `apps/opik-backend/src/main/java/com/comet/opik/domain/mapping/otel/GenAIMappingRules.java`
- **Target module/layer in our repo:**
  - `packages/gateway/src/server-complete.ts`, `packages/gateway/src/budget/rate-and-budget.ts`, & `packages/core/src/state/pipeline-state.ts` (layered org/env -> bundled catalog -> provider override pricing with `alias_of` resolution, `requestedModel`/`reportedModel` fallback, and `costSource` ledger attribution)
  - `packages/cli/test/` & new CI eval harness (flake-tolerant `runsPerItem`/`passThreshold` policy, `scoringFailed` exclusion, deterministic JSON/regex/exact-match scorers, and `gen_ai.evaluation.*` OTel event emission)

---

### Arize Phoenix (`Arize-ai/phoenix`)

- **URL:** https://github.com/Arize-ai/phoenix
- **Category:** `observability` — Observability and eval-ops
- **SPDX License:** `Elastic-2.0` (ELv2, non-OSI source-available; GitHub API reports `NOASSERTION`; root `LICENSE` is ELv2 and `IP_NOTICE` asserts U.S. Patent Nos. `11,315,043` and `11,615,345`; `js/packages/phoenix-evals` includes a package-local `Apache-2.0` `LICENSE`, while `js/packages/phoenix-otel` and `js/packages/phoenix-client` declare `"license": "Apache-2.0"` in `package.json` without a local `LICENSE` file)
- **Primary Language:** Python (`>=3.11, <3.16`)
- **Tier:** `slightly complex` (`slightly complex (local-first tracing + evals)`)
- **Verdict:** `REJECT`
- **Confidence:** `High`
- **Reason:** Non-OSI `Elastic-2.0` root license with explicit patent claims (`IP_NOTICE`) disqualifies `ADOPT` of the Python server; its TypeScript subpackages either lack a package-local `LICENSE` and require Node `>=22.15.0` (`@arizeai/phoenix-otel`, `@arizeai/phoenix-client`) or pull in Vercel AI SDK `ai@^7.1.20` + `jsonpath-plus` (`@arizeai/phoenix-evals`), bypassing our zero-key OIDC gateway, while its core pricing/OTel/eval patterns are already covered cleanly without ELv2/patent risk by MIT Langfuse core and Apache-2.0 MLflow/Opik.

---

## Batch Triage Table

| Project | GitHub ID | Category | Verdict | 1-line Rationale |
| --- | --- | --- | --- | --- |
| Langfuse | `langfuse/langfuse` | `observability` | `ABSORB` | Mixed MIT/proprietary `ee/LICENSE` and 7-service ClickHouse/Postgres stack block `ADOPT`; absorb MIT conditional multi-tier per-model pricing (`pricing-tiers/`), OTel GenAI span attributes, and fail-closed trace-ID eval sampling into `packages/{core,gateway}`. |
| MLflow | `mlflow/mlflow` | `observability` | `ABSORB` | Heavy Python ML platform with CJS-only `@mlflow/core` SDK blocks `ADOPT`; absorb Apache-2.0 declarative CI `QualityCriteriaRule` thresholds, OTel GenAI SemConv v1.41+ translation, and git-provenance eval tagging into `packages/{core,gateway,cli}`. |
| Opik | `comet-ml/opik` | `observability` | `ABSORB` | Heavy Java/ClickHouse/MySQL cluster and 25-dep WASM/Vercel-AI TS SDK block `ADOPT`; absorb Apache-2.0 layered pricing with `alias_of`/`reportedModel` attribution, flake-tolerant `runsPerItem`/`passThreshold` suites, and `scoringFailed` isolation into `packages/{core,gateway,cli}`. |
| Arize Phoenix | `Arize-ai/phoenix` | `observability` | `REJECT` | Non-OSI `Elastic-2.0` Python server with `IP_NOTICE` patent claims and heavy/gateway-bypassing TS subpackage deps (`ai`, `jsonpath-plus`, Node `>=22.15`); core pricing/OTel/eval patterns are already cleanly covered by MIT Langfuse core and Apache-2.0 MLflow/Opik. |
