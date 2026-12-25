import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assertLiveEnabled,
  assertLoggingNotOwnedByLiveStage,
  isLiveLoadEnabled,
  isLiveLogTapEnabled,
  isLiveWebEnabled,
  LIVE_LOAD_VARIABLE,
  LIVE_STAGE_PATTERN,
  LIVE_WEB_VARIABLE,
  resolveLiveLogTap,
  resolveLiveStage,
} from './live-guard.js';

describe('Log_Tap guards (GAP-P3-63)', () => {
  const DEV = '/aws/bedrock/invocations/dev';
  const OWN = '/aws/bedrock/invocations/itest';

  it('enables the Log_Tap only for exactly 1', () => {
    expect(isLiveLogTapEnabled({ HECATON_LIVE_LOG_TAP: '1' })).toBe(true);
    expect(isLiveLogTapEnabled({})).toBe(false);
    expect(isLiveLogTapEnabled({ HECATON_LIVE_LOG_TAP: 'true' })).toBe(false);
  });

  it('refuses account logging that points at the live stage', () => {
    expect(() => assertLoggingNotOwnedByLiveStage(OWN, OWN)).toThrow(
      `points at the live stage's own log group ${OWN}`,
    );
    expect(() => assertLoggingNotOwnedByLiveStage(DEV, OWN)).not.toThrow();
    expect(() => assertLoggingNotOwnedByLiveStage(undefined, OWN)).not.toThrow();
  });

  it('resolves the owner log group as the Log_Tap', () => {
    expect(resolveLiveLogTap(DEV, OWN)).toBe(DEV);
    expect(() => resolveLiveLogTap(undefined, OWN)).toThrow('needs account Bedrock logging');
    expect(() => resolveLiveLogTap(OWN, OWN)).toThrow('own log group');
  });
});

describe('resolveLiveStage examples', () => {
  it('defaults to itest when unset', () => {
    expect(resolveLiveStage({})).toBe('itest');
  });

  it('accepts itest and itest-a', () => {
    expect(resolveLiveStage({ HECATON_LIVE_STAGE: 'itest' })).toBe('itest');
    expect(resolveLiveStage({ HECATON_LIVE_STAGE: 'itest-a' })).toBe('itest-a');
  });

  it.each(['dev', 'prod', '', 'ITEST', 'itest_a', `itest${'a'.repeat(21)}`])(
    'rejects %j',
    (stage) => {
      expect(() => resolveLiveStage({ HECATON_LIVE_STAGE: stage })).toThrow();
    },
  );
});

describe('assertLiveEnabled examples', () => {
  it('passes only when HECATON_LIVE is 1', () => {
    expect(() => assertLiveEnabled({ HECATON_LIVE: '1' })).not.toThrow();
    expect(() => assertLiveEnabled({})).toThrow();
    expect(() => assertLiveEnabled({ HECATON_LIVE: '0' })).toThrow();
    expect(() => assertLiveEnabled({ HECATON_LIVE: 'true' })).toThrow();
    expect(() => assertLiveEnabled({ HECATON_LIVE: '' })).toThrow();
  });
});

describe('isLiveWebEnabled examples', () => {
  it('names the variable', () => {
    expect(LIVE_WEB_VARIABLE).toBe('HECATON_LIVE_WEB');
  });

  it('is true only when HECATON_LIVE_WEB is 1', () => {
    expect(isLiveWebEnabled({ HECATON_LIVE_WEB: '1' })).toBe(true);
    expect(isLiveWebEnabled({})).toBe(false);
    expect(isLiveWebEnabled({ HECATON_LIVE_WEB: '0' })).toBe(false);
    expect(isLiveWebEnabled({ HECATON_LIVE_WEB: 'true' })).toBe(false);
    expect(isLiveWebEnabled({ HECATON_LIVE_WEB: '' })).toBe(false);
    expect(isLiveWebEnabled({ HECATON_LIVE: '1' })).toBe(false);
  });
});

describe('Property 14: The live stage guard accepts only isolated stages', () => {
  /**
   * **Validates: Requirements 18.2, 18.3, 18.4**
   */
  it('resolveLiveStage returns the stage iff it matches the itest pattern', () => {
    const stageArb = fc.oneof(
      fc.string(),
      fc.stringMatching(/^itest[a-z0-9-]{0,25}$/),
      fc.constantFrom('dev', 'prod', 'itest', ''),
    );
    fc.assert(
      fc.property(stageArb, (stage) => {
        const env = { HECATON_LIVE_STAGE: stage };
        if (LIVE_STAGE_PATTERN.test(stage)) {
          expect(resolveLiveStage(env)).toBe(stage);
          expect(stage.startsWith('itest')).toBe(true);
        } else {
          expect(() => resolveLiveStage(env)).toThrow();
        }
      }),
      { numRuns: 200 },
    );
  });

  it('assertLiveEnabled throws for every environment where HECATON_LIVE is not 1', () => {
    const envArb = fc.dictionary(
      fc.constantFrom('HECATON_LIVE', 'HECATON_LIVE_STAGE', 'AWS_PROFILE', 'OTHER'),
      fc.oneof(fc.string(), fc.constantFrom('1', '0', 'true')),
    );
    fc.assert(
      fc.property(envArb, (env) => {
        if (env.HECATON_LIVE === '1') {
          expect(() => assertLiveEnabled(env)).not.toThrow();
        } else {
          expect(() => assertLiveEnabled(env)).toThrow();
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('isLiveLoadEnabled examples', () => {
  it('names the variable', () => {
    expect(LIVE_LOAD_VARIABLE).toBe('HECATON_LIVE_LOAD');
  });

  it('is on for 1', () => {
    expect(isLiveLoadEnabled({ HECATON_LIVE_LOAD: '1' })).toBe(true);
  });

  it.each([undefined, '0', 'true', ' 1', '1 ', ''])('is off for %j', (value) => {
    expect(isLiveLoadEnabled({ HECATON_LIVE_LOAD: value })).toBe(false);
  });
});
