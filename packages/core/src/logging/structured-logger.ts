import { redactSecrets } from "../security/secret-redactor.js";

export type LogLevel = "debug" | "info" | "warn" | "error" | "critical";

export interface WritableLogStream {
  write(chunk: string): unknown;
}

export interface LoggerOptions {
  level?: LogLevel;
  component?: string;
  stream?: WritableLogStream;
  errorStream?: WritableLogStream;
}

export interface StructuredLogger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  critical(event: string, fields?: Record<string, unknown>): void;
}

const LOG_LEVEL_WEIGHT: Readonly<Record<LogLevel, number>> = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  critical: 50,
});

const SENSITIVE_KEY_RE =
  /authorization|token|secret|password|passwd|apikey|api_key|cookie|privatekey|private_key/i;

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function sanitizeString(input: string): string {
  const noAnsi = input.replace(ANSI_ESCAPE_RE, "");
  return redactSecrets(noAnsi).redacted;
}

function sanitizeValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === "string") {
    return sanitizeString(value);
  }
  if (value instanceof Error) {
    const errRecord: Record<string, unknown> = {
      name: sanitizeString(value.name),
      message: sanitizeString(value.message),
    };
    const maybeCode = (value as { code?: unknown }).code;
    if (typeof maybeCode === "string" || typeof maybeCode === "number") {
      errRecord.code = maybeCode;
    }
    return errRecord;
  }
  if (depth >= 6) {
    return "[TRUNCATED]";
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[CIRCULAR]";
    }
    seen.add(value);

    if (Array.isArray(value)) {
      return value
        .map((item) => sanitizeValue(item, seen, depth + 1))
        .filter((item) => item !== undefined);
    }

    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined || SENSITIVE_KEY_RE.test(key)) {
        continue;
      }
      const cleaned = sanitizeValue(val, seen, depth + 1);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    return out;
  }
  return sanitizeString(String(value));
}

export function createLogger(options: LoggerOptions = {}): StructuredLogger {
  const minWeight = LOG_LEVEL_WEIGHT[options.level ?? "info"];
  const component = options.component;
  const infoStream: WritableLogStream = options.stream ?? process.stdout;
  const errStream: WritableLogStream =
    options.errorStream ?? options.stream ?? process.stderr;

  const emit = (
    level: LogLevel,
    event: string,
    fields?: Record<string, unknown>,
  ): void => {
    if (LOG_LEVEL_WEIGHT[level] < minWeight) {
      return;
    }

    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      event: sanitizeString(event),
    };
    if (component !== undefined && component.length > 0) {
      record.component = sanitizeString(component);
    }

    if (fields !== undefined) {
      const cleanedFields = sanitizeValue(fields, new WeakSet<object>(), 0);
      if (
        typeof cleanedFields === "object" &&
        cleanedFields !== null &&
        !Array.isArray(cleanedFields)
      ) {
        for (const [k, v] of Object.entries(cleanedFields)) {
          if (k === "timestamp" || k === "level" || k === "event") {
            continue;
          }
          record[k] = v;
        }
      }
    }

    const line = `${JSON.stringify(record)}\n`;
    const target =
      level === "error" || level === "critical" ? errStream : infoStream;
    target.write(line);
  };

  return {
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    critical: (event, fields) => emit("critical", event, fields),
  };
}
