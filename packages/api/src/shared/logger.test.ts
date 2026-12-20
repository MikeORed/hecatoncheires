import { describe, expect, it } from 'vitest';
import { createLogger, formatLogLine } from './logger.js';

describe('logger', () => {
  it('keeps level and msg when fields try to overwrite them', () => {
    const line = JSON.parse(formatLogLine('INFO', 'real', { level: 'X', msg: 'fake', n: 1 }));
    expect(line).toEqual({ level: 'INFO', msg: 'real', n: 1 });
  });

  it('writes info and error to their own sinks', () => {
    const info: string[] = [];
    const error: string[] = [];
    const log = createLogger(
      (l) => info.push(l),
      (l) => error.push(l),
    );
    log.info('a', { count: 2 });
    log.error('b');
    expect(JSON.parse(info[0]!)).toEqual({ count: 2, level: 'INFO', msg: 'a' });
    expect(JSON.parse(error[0]!)).toEqual({ level: 'ERROR', msg: 'b' });
  });
});
