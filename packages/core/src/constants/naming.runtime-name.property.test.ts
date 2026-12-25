// Feature: agentcore-runtime-keystone, Property 1: Runtime names are derived and checked consistently
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { NamingGenerator, RUNTIME_NAME_PATTERN, isValidRuntimeName } from './naming.js';
import { arbConfigName } from '../test-generators/agent-configuration.arb.js';

/** Stage pattern of the platform, covering its length limit. */
const arbStage = fc.stringMatching(/^[a-z][a-z0-9-]{0,24}$/);

describe('Property 1: Runtime names are derived and checked consistently', () => {
  /**
   * **Validates: Requirements 3.3, 3.4**
   */
  it('runtimeName equals hecaton_{stage}_{configName}_runtime with hyphens as underscores', () => {
    fc.assert(
      fc.property(arbStage, arbConfigName, (stage, configName) => {
        const name = new NamingGenerator(stage).runtimeName(configName);
        expect(name).toBe(`hecaton_${stage}_${configName}_runtime`.replace(/-/g, '_'));
        expect(name).not.toContain('-');
      }),
      { numRuns: 200 },
    );
  });

  /**
   * **Validates: Requirements 3.3, 3.4**
   */
  it('isValidRuntimeName agrees with the pattern, so the 48 character limit decides', () => {
    fc.assert(
      fc.property(arbStage, arbConfigName, (stage, configName) => {
        const name = new NamingGenerator(stage).runtimeName(configName);
        expect(isValidRuntimeName(name)).toBe(RUNTIME_NAME_PATTERN.test(name));
        expect(isValidRuntimeName(name)).toBe(name.length <= 48);
      }),
      { numRuns: 200 },
    );
  });

  /**
   * **Validates: Requirements 3.4**
   */
  it('isValidRuntimeName agrees with the pattern on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (s) => {
        expect(isValidRuntimeName(s)).toBe(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(s));
      }),
      { numRuns: 200 },
    );
  });
});
