export { CliError, CliUsageError } from "./errors.js";
export {
  assertNoToolsAllowed,
  assertReadOnlyToolsOnly,
  type CliEnvConfig,
  type ContextGateMode,
  loadCliEnvConfig,
  validateCommitSha,
} from "./config/env.js";
export {
  ContextGate,
  type ContextGateEvaluation,
  ContextGateExceededError,
  type ContextGateOptions,
  type ContextPriority,
  type ContextSegment,
  estimateTokens,
} from "./context/context-gate.js";
export {
  EccAssetLoader,
  type EccAssetLoaderOptions,
  type LeanProfile,
  type LoadedPrompt,
  type LoadedRule,
  MAX_TOTAL_RULES_BYTES,
} from "./assets/ecc-asset-loader.js";
export {
  assertNoSymlinkInPath,
  runTestCommand,
  SAFE_REL_PATH_RE,
  scrubChildTestEnv,
  writeFileAtomic,
} from "./util/fs-atomic.js";
export {
  assertSafeGatewayUrl,
  BudgetExceededError,
  type FetchLike,
  fetchGitHubOidcToken,
  GatewayClient,
  type GatewayClientOptions,
  GatewayHttpError,
  isLoopbackHostname,
} from "./client/gateway-client.js";
export {
  runStaticGates,
  type RunStaticGatesOptions,
  type RunStaticGatesResult,
  type StaticGateViolation,
} from "./commands/static-gates.js";
export {
  runPlan,
  type RunPlanOptions,
  type RunPlanResult,
} from "./commands/plan.js";
export {
  runTddRed,
  type RunTddRedOptions,
  type RunTddRedResult,
} from "./commands/tdd-red.js";
export {
  runTddGreen,
  type RunTddGreenOptions,
  type RunTddGreenResult,
} from "./commands/tdd-green.js";
export {
  runBuildFix,
  type RunBuildFixOptions,
  type RunBuildFixResult,
} from "./commands/build-fix.js";
export {
  runReviewDimension,
  type RunReviewDimensionOptions,
} from "./commands/review-dimension.js";
export {
  runVerifyFindings,
  type RunVerifyFindingsOptions,
} from "./commands/verify-findings.js";
export {
  runMemoryCompact,
  type RunMemoryCompactOptions,
  type RunMemoryCompactResult,
} from "./commands/memory-compact.js";
export {
  type InitPreset,
  runInit,
  type RunInitOptions,
  type RunInitResult,
} from "./commands/init.js";
export { CLI_VERSION, type CliIoStreams, runCli } from "./bin/ecc-ci.js";
