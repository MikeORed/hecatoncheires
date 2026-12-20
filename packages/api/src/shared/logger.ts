/** Structured logger. Callers pass counts and reasons only, never Content_Fields. */
export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

type Write = (line: string) => void;

/**
 * One JSON line per call. `level` and `msg` follow the field spread, so a caller-supplied field
 * named `level` or `msg` cannot overwrite them.
 */
export function formatLogLine(
  level: 'INFO' | 'ERROR',
  msg: string,
  fields?: Record<string, unknown>,
): string {
  return JSON.stringify({ ...fields, level, msg });
}

/** Logger that writes JSON lines through the given sinks (console by default, resolved per call). */
export function createLogger(
  writeInfo: Write = (line) => console.info(line),
  writeError: Write = (line) => console.error(line),
): Logger {
  return {
    info: (msg, fields) => writeInfo(formatLogLine('INFO', msg, fields)),
    error: (msg, fields) => writeError(formatLogLine('ERROR', msg, fields)),
  };
}
