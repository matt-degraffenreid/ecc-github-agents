/**
 * Strips unquoted `#...` shell comments per line BEFORE unfolding `\\\r?\n`
 * line continuations so `# comment \\\nnpm ci` cannot swallow the next command.
 */
export function stripShellCommentsAndUnfold(script: string): string {
  const lines = script.split(/\r?\n/);
  let output = "";
  let inSingle = false;
  let inDouble = false;

  for (const line of lines) {
    let cleaned = "";
    let escaped = false;

    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i] ?? "";
      if (inSingle) {
        if (ch === "'") inSingle = false;
        cleaned += ch;
        continue;
      }
      if (inDouble) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inDouble = false;
        }
        cleaned += ch;
        continue;
      }
      if (escaped) {
        escaped = false;
        cleaned += ch;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        cleaned += ch;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        cleaned += ch;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        cleaned += ch;
        continue;
      }
      if (ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1] ?? ""))) {
        break;
      }
      cleaned += ch;
    }

    if (escaped && !inSingle) {
      output += cleaned.slice(0, -1);
      if (!inDouble) output += " ";
    } else {
      output += `${cleaned}\n`;
    }
  }

  return output;
}

/**
 * Extracts inner shell commands inside `$(...)` (excluding `$((...))` arithmetic)
 * and backticks `` `...` `` outside single quotes.
 */
export function extractCommandSubstitutions(segment: string): string[] {
  const extracted: string[] = [];
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i] ?? "";
    const next = segment[i + 1] ?? "";

    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = true;
      continue;
    }

    if (ch === "$" && next === "(") {
      if (segment[i + 2] === "(") continue;
      let depth = 1;
      let j = i + 2;
      let innerSingle = false;
      let innerDouble = false;
      let innerEsc = false;

      while (j < segment.length && depth > 0) {
        const c = segment[j] ?? "";
        if (innerSingle) {
          if (c === "'") innerSingle = false;
        } else if (innerEsc) {
          innerEsc = false;
        } else if (c === "\\") {
          innerEsc = true;
        } else if (c === '"') {
          innerDouble = !innerDouble;
        } else if (c === "'" && !innerDouble) {
          innerSingle = true;
        } else if (!innerDouble) {
          if (c === "(") {
            depth += 1;
          } else if (c === ")") {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        j += 1;
      }

      if (depth === 0) {
        const inner = segment.slice(i + 2, j).trim();
        if (inner.length > 0) extracted.push(inner);
        i = j;
      }
      continue;
    }

    if (ch === "`") {
      let j = i + 1;
      let btEsc = false;
      while (j < segment.length) {
        const c = segment[j] ?? "";
        if (btEsc) {
          btEsc = false;
        } else if (c === "\\") {
          btEsc = true;
        } else if (c === "`") {
          break;
        }
        j += 1;
      }
      if (j < segment.length && segment[j] === "`") {
        const inner = segment.slice(i + 1, j).trim();
        if (inner.length > 0) extracted.push(inner);
        i = j;
      }
    }
  }

  return extracted;
}

/**
 * Splits a shell script into executable command segments, respecting quotes,
 * backslash escapes, `$(...)` nesting, and extracting nested command substitutions.
 */
export function splitShellSegments(script: string, depth = 0): string[] {
  const unfolded = stripShellCommentsAndUnfold(script);
  const rawSegments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let substDepth = 0;

  const pushCurrent = (): void => {
    const trimmed = current.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) {
      rawSegments.push(trimmed);
    }
    current = "";
  };

  for (let i = 0; i < unfolded.length; i += 1) {
    const ch = unfolded[i] ?? "";
    const next = unfolded[i + 1] ?? "";

    if (inSingle) {
      if (ch === "'") inSingle = false;
      current += ch;
      continue;
    }
    if (escaped) {
      escaped = false;
      current += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      current += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === "$" && next === "(" && unfolded[i + 2] !== "(") {
      substDepth += 1;
      current += "$(";
      i += 1;
      continue;
    }
    if (substDepth > 0 && !inDouble) {
      if (ch === "(") substDepth += 1;
      else if (ch === ")") substDepth -= 1;
      current += ch;
      continue;
    }
    if (!inDouble && substDepth === 0) {
      if (ch === "\n" || ch === "\r" || ch === ";" || ch === "|") {
        if (ch === "|" && next === "|") i += 1;
        pushCurrent();
        continue;
      }
      if (ch === "&" && next === "&") {
        pushCurrent();
        i += 1;
        continue;
      }
    }
    current += ch;
  }

  pushCurrent();

  if (depth >= 4) return rawSegments;

  const allSegments: string[] = [];
  for (const seg of rawSegments) {
    allSegments.push(seg);
    for (const inner of extractCommandSubstitutions(seg)) {
      allSegments.push(...splitShellSegments(inner, depth + 1));
    }
  }
  return allSegments;
}

/**
 * Strips leading `VAR=val` assignments (and optional `env` wrapper) so
 * `FOO='--ignore-scripts' npm ci` cannot disguise install flags.
 */
export function stripLeadingEnvAssignments(segment: string): string {
  let pos = 0;
  const len = segment.length;
  const skipWs = (): void => {
    while (pos < len && /\s/.test(segment[pos] ?? "")) pos += 1;
  };
  skipWs();

  while (pos < len) {
    if (/^env(?:\s|$)/.test(segment.slice(pos))) {
      pos += 3;
      skipWs();
      continue;
    }
    const assignMatch = /^[A-Za-z_][A-Za-z0-9_]*=/.exec(segment.slice(pos));
    if (!assignMatch) break;

    pos += assignMatch[0].length;
    let inSingle = false;
    let inDouble = false;
    let escaped = false;

    while (pos < len) {
      const ch = segment[pos] ?? "";
      if (inSingle) {
        if (ch === "'") inSingle = false;
      } else if (inDouble) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inDouble = false;
      } else if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === '"') {
        inDouble = true;
      } else if (/\s/.test(ch)) {
        break;
      }
      pos += 1;
    }
    skipWs();
  }

  return segment.slice(pos);
}

/**
 * Quote-aware shell command tokenizer producing argv tokens with outer quotes stripped.
 */
export function tokenizeShellCommand(cmd: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i] ?? "";
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else current += ch;
      inToken = true;
      continue;
    }
    if (inDouble) {
      if (escaped) {
        escaped = false;
        current += ch;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }
    if (escaped) {
      escaped = false;
      current += ch;
      inToken = true;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      inToken = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      inToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (inToken) tokens.push(current);
  return tokens;
}
