export class CliError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(code: string, message: string, exitCode = 1) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export class CliUsageError extends CliError {
  constructor(code: string, message: string) {
    super(code, message, 2);
    this.name = "CliUsageError";
  }
}
