# Contributing to `ecc-github-agents`

Contributions are welcome under the Apache-2.0 license.

## Development Standards

1. **Spec-Driven Design First:** Update or add specifications under `docs/spec/` before altering contracts, schemas, or security boundaries.
2. **Safe Dependency Installs:** Always install dependencies with lifecycle scripts disabled:
   ```bash
   npm ci --ignore-scripts
   ```
   Runtime dependencies MUST remain pure JavaScript/TypeScript with zero native `node-gyp` build requirements.
3. **Verification Gates:** Every change MUST pass:
   - TypeScript strict compilation (`npm run build` and `npm run typecheck`)
   - ESLint (`npm run lint`)
   - Unit and integration tests with `>= 80%` lines, branches, functions, and statements coverage (`npm test`)
   - Static workflow/Unicode/OSS sanitization checks (`bash scripts/sanitize-check.sh`)
4. **Atomic Conventional Commits:** Keep commits single-purpose (`< 600` LOC, zero mixed generated/source diffs) following Conventional Commits v1.0.0 (`feat`, `fix`, `refactor`, `docs`, `test`, `ci`, `build`, `chore`).
5. **Public OSS Hygiene:** Never commit secrets, private keys, internal tracker IDs, corporate hostnames, hardcoded personal home directories, or real non-public email addresses.
