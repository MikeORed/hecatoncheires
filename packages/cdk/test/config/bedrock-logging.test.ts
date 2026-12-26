import { describe, expect, it } from 'vitest';
import {
  assertLoggingOwner,
  resolveLogTap,
  resolveManageBedrockLogging,
} from '../../lib/config/bedrock-logging.js';

const DEV_GROUP = '/aws/bedrock/invocations/dev';
const ITEST_GROUP = '/aws/bedrock/invocations/itest';

describe('resolveManageBedrockLogging', () => {
  it.each([undefined, true, 'true', '', 'no'])('is true for %s', (raw) => {
    expect(resolveManageBedrockLogging(raw)).toBe(true);
  });

  it.each([false, 'false'])('is false for %s', (raw) => {
    expect(resolveManageBedrockLogging(raw)).toBe(false);
  });
});

describe('assertLoggingOwner', () => {
  it.each(['itest', 'itest-a1'])('refuses ownership on %s', (stage) => {
    expect(() => assertLoggingOwner(stage, true)).toThrow(
      `Stage ${stage} must not own the account Bedrock logging configuration`,
    );
  });

  it.each(['dev', 'prod', 'synth'])('allows ownership on %s', (stage) => {
    expect(() => assertLoggingOwner(stage, true)).not.toThrow();
  });

  it('allows any stage that does not own logging', () => {
    expect(() => assertLoggingOwner('itest', false)).not.toThrow();
  });
});

describe('resolveLogTap', () => {
  it.each([undefined, null, ''])('is undefined for %s', (raw) => {
    expect(resolveLogTap(raw, 'itest', false, ITEST_GROUP)).toBeUndefined();
  });

  it('returns the log group name', () => {
    expect(resolveLogTap(DEV_GROUP, 'itest', false, ITEST_GROUP)).toBe(DEV_GROUP);
  });

  it.each([42, 'has space', 'a:b', 'x'.repeat(513)])(
    'refuses a value that is not a name: %s',
    (raw) => {
      expect(() => resolveLogTap(raw, 'itest', false, ITEST_GROUP)).toThrow(
        'bedrockLogTapGroup must be a CloudWatch Logs log group name',
      );
    },
  );

  it('refuses a Log_Tap on a stage that owns logging', () => {
    expect(() => resolveLogTap(DEV_GROUP, 'synth', true, '/aws/bedrock/invocations/synth')).toThrow(
      'bedrockLogTapGroup needs -c manageBedrockLogging=false',
    );
  });

  it('refuses the own log group', () => {
    expect(() => resolveLogTap(ITEST_GROUP, 'itest', false, ITEST_GROUP)).toThrow(
      'names the own log group of stage itest',
    );
  });
});
