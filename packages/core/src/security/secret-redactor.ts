export interface RedactionResult {
  redacted: string;
  redactionCount: number;
}

const REDACTED_MARKER = "[REDACTED]";

const PEM_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const GITHUB_CLASSIC_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}\b/g;
const GITHUB_FINE_TOKEN_RE = /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/g;
const ANTHROPIC_KEY_RE = /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g;
const OPENAI_KEY_RE = /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g;
const AWS_ACCESS_KEY_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const AUTH_HEADER_RE = /(\bAuthorization\s*:\s*)([^\r\n]+)/gi;
const COOKIE_HEADER_RE = /(\b(?:Set-)?Cookie\s*:\s*)([^\r\n]+)/gi;
const BEARER_TOKEN_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const QUERY_SECRET_RE =
  /([?&](?:access_token|api_key|apikey|key|token)=)([^&#\s"'<>]+)/gi;
const DOUBLE_QUOTED_SECRET_RE =
  /("(?:secret|token|api_key|apikey|password|passwd|private_key|access_token|refresh_token|client_secret)"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")/gi;
const SINGLE_QUOTED_SECRET_RE =
  /('(?:secret|token|api_key|apikey|password|passwd|private_key|access_token|refresh_token|client_secret)'\s*:\s*')([^'\\]*(?:\\.[^'\\]*)*)(')/gi;

function isAlreadyRedacted(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length === 0 ||
    trimmed === REDACTED_MARKER ||
    trimmed === `Bearer ${REDACTED_MARKER}`
  );
}

/**
 * Deterministically redacts known credential formats, HTTP auth/cookie headers,
 * URL secret query parameters, and single/double-quoted secret key-value fields.
 */
export function redactSecrets(input: string): RedactionResult {
  let redactionCount = 0;
  let output = input;

  const replaceWhole = (re: RegExp): void => {
    output = output.replace(re, () => {
      redactionCount += 1;
      return REDACTED_MARKER;
    });
  };

  const replacePrefixValue = (re: RegExp, preserveBearer = false): void => {
    output = output.replace(re, (full, prefix: string, value: string) => {
      if (isAlreadyRedacted(value)) {
        return full;
      }
      redactionCount += 1;
      if (preserveBearer && /^Bearer\s+/i.test(value)) {
        return `${prefix}Bearer ${REDACTED_MARKER}`;
      }
      return `${prefix}${REDACTED_MARKER}`;
    });
  };

  const replaceQuoted = (re: RegExp): void => {
    output = output.replace(
      re,
      (full, prefix: string, value: string, suffix: string) => {
        if (isAlreadyRedacted(value)) {
          return full;
        }
        redactionCount += 1;
        return `${prefix}${REDACTED_MARKER}${suffix}`;
      },
    );
  };

  replaceWhole(PEM_BLOCK_RE);
  replaceWhole(PEM_HEADER_RE);
  replaceWhole(GITHUB_CLASSIC_TOKEN_RE);
  replaceWhole(GITHUB_FINE_TOKEN_RE);
  replaceWhole(ANTHROPIC_KEY_RE);
  replaceWhole(OPENAI_KEY_RE);
  replaceWhole(AWS_ACCESS_KEY_RE);

  replacePrefixValue(AUTH_HEADER_RE, true);
  replacePrefixValue(COOKIE_HEADER_RE);
  replacePrefixValue(BEARER_TOKEN_RE);
  replacePrefixValue(QUERY_SECRET_RE);

  replaceQuoted(DOUBLE_QUOTED_SECRET_RE);
  replaceQuoted(SINGLE_QUOTED_SECRET_RE);

  return { redacted: output, redactionCount };
}

export function containsSecret(input: string): boolean {
  return redactSecrets(input).redactionCount > 0;
}
