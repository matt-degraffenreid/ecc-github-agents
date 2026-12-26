# `@ecc-github-agents/cli`

Deterministic `ecc-ci` CLI runtime, consumer workflow scaffolder (`ecc-ci init`), and importable ESM SDK for `ecc-github-agents`.

Pure-JavaScript ESM package (`Node >= 22.0.0`, zero native `node-gyp` addons, compatible with `npm ci --ignore-scripts`).

## Installation

```bash
npm install --ignore-scripts @ecc-github-agents/cli
```

## CLI Subcommands (`ecc-ci`)

| Subcommand | Purpose |
|---|---|
| `ecc-ci static-gates --repo <dir> [--json]` | Offline 10-rule GitHub Actions security validation + Unicode BiDi scan (`0` network calls) |
| `ecc-ci plan --repo <dir> --issue-json <file> --out-plan <file> --out-telemetry <file>` | Read-only repo analysis, BM25 `lean@1` skill routing, canonical `planSha256` plan output |
| `ecc-ci tdd-red --repo <dir> --spec <file> --out-manifest <file> --out-telemetry <file>` | Generates failing RED-phase tests strictly inside test paths (`RedManifestSchema`) |
| `ecc-ci tdd-green --repo <dir> --spec <file> --red-manifest <file> --out-telemetry <file>` | Implements minimal GREEN code with path containment, config-protection, and anti-skip guards |
| `ecc-ci build-fix --repo <dir> --failure-log <file> --out-telemetry <file>` | Generates bounded CI fixes with `errorHash` stall detection and retry ceiling |
| `ecc-ci review-dimension --context <file> --rules-dir <dir> --out <file>` | Zero-tool (`ECC_ALLOWED_TOOLS=NONE`) single-dimension PR review emitting `FINDINGS_SCHEMA` |
| `ecc-ci verify-findings --barrier-dir <dir> --out <file>` | Deduplicates findings and runs fail-closed `reasoning`-tier skeptic (`REFUTE_MIN_CONFIDENCE=0.8`) |
| `ecc-ci memory-compact --diff <file> --memory-dir <dir> --enforce-schema ecc.memory.v1` | Compacts merged diffs into validated `ecc.memory.v1` (`trust: "unreviewed"`) markdown entries |
| `ecc-ci init --target <dir> [--preset minimal\|review-only\|full]` | Scaffolds SHA-pinned workflows + `.ecc/config.json` that pass `ecc-ci static-gates` |

## Quickstart

Run offline static security gates on any repository:

```bash
npx --no-install ecc-ci static-gates --repo .
```

Scaffold a SHA-pinned PR review workflow into a consumer repository:

```bash
npx --no-install ecc-ci init \
  --target . \
  --preset review-only \
  --owner "<owner>" \
  --ref "<40-char-release-commit-sha>" \
  --image "ghcr.io/<owner>/ecc-ci-runner@sha256:<64-char-digest>" \
  --gateway-url "https://gateway.example.com"
```

## Programmatic ESM SDK

Exports `runStaticGates`, `runPlan`, `runTddRed`, `runTddGreen`, `runBuildFix`, `runReviewDimension`, `runVerifyFindings`, `runMemoryCompact`, `runInit`, `runCli`, `GatewayClient`, `EccAssetLoader`, `ContextGate`, `loadCliEnvConfig`, `CliError`, and `CliUsageError`.

## Attribution & License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution, including `affaan-m/ECC` (`v2.2.3`, MIT License).
