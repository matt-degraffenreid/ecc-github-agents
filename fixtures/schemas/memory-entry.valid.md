---
schemaVersion: ecc.memory.v1
id: mem_oidc_jwks_pin
scope: team
trust: unreviewed
kind: decision
title: Hardcode RS256 for GitHub OIDC JWKS verification
sourceCommitSha: 0123456789abcdef0123456789abcdef01234567
---

Always pass `algorithms: ["RS256"]` explicitly to `jwtVerify` so algorithm confusion and `alg: none` tokens fail closed before request parsing.
