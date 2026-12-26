export interface UnicodeViolation {
  rule: "UNICODE_UNSAFE_CHAR";
  file: string;
  line: number;
  column: number;
  codePoint: string;
  message: string;
}

export interface UnicodeScanResult {
  ok: boolean;
  violations: UnicodeViolation[];
}

/**
 * Matches Trojan Source BiDi override/isolate characters, zero-width invisibles,
 * BOM, and dangerous ASCII/C1 control characters (excluding \t, \n, \r).
 */
// eslint-disable-next-line no-control-regex
export const UNSAFE_UNICODE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;

// eslint-disable-next-line no-control-regex
const UNSAFE_UNICODE_GLOBAL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function formatCodePoint(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

export function containsUnsafeUnicode(text: string): boolean {
  return UNSAFE_UNICODE_RE.test(text);
}

export function scanUnicodeSafety(
  text: string,
  filePath = "<input>",
): UnicodeScanResult {
  const violations: UnicodeViolation[] = [];
  if (!UNSAFE_UNICODE_RE.test(text)) {
    return { ok: true, violations };
  }

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    UNSAFE_UNICODE_GLOBAL_RE.lastIndex = 0;
    let match: RegExpExecArray | null = UNSAFE_UNICODE_GLOBAL_RE.exec(lineText);
    while (match !== null) {
      const char = match[0];
      const cp = char.codePointAt(0) ?? 0;
      const codePoint = formatCodePoint(cp);
      violations.push({
        rule: "UNICODE_UNSAFE_CHAR",
        file: filePath,
        line: i + 1,
        column: match.index + 1,
        codePoint,
        message: `Unsafe Unicode BiDi/control character ${codePoint} detected`,
      });
      match = UNSAFE_UNICODE_GLOBAL_RE.exec(lineText);
    }
  }

  return { ok: violations.length === 0, violations };
}

export function stripUnsafeUnicode(text: string): string {
  return text.replace(UNSAFE_UNICODE_GLOBAL_RE, "");
}
