import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { NamingGenerator } from './naming.js';

/** Valid configNames: ^[a-z][a-z0-9-]*[a-z0-9]$, 2-40 chars. */
const validConfigName = fc
  .stringMatching(/^[a-z][a-z0-9-]*[a-z0-9]$/)
  .filter((s) => s.length >= 2 && s.length <= 40);

/** Valid stages: a single hyphen-free segment, as used in resource names. */
const validStage = fc.stringMatching(/^[a-z][a-z0-9]{0,11}$/);

describe('composite alarm names round-trip', () => {
  it('parseCompositeAlarmName(compositeAlarmName(x)) returns x and the name keeps the deployed pattern', () => {
    fc.assert(
      fc.property(validStage, validConfigName, (stage, configName) => {
        const naming = new NamingGenerator(stage);
        const alarmName = naming.compositeAlarmName(configName);

        expect(alarmName).toBe(`hecaton-${stage}-${configName}-composite`);
        expect(naming.parseCompositeAlarmName(alarmName)).toBe(configName);
      }),
      { numRuns: 100 },
    );
  });
});
