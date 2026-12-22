// Feature: detection-and-speed, Property 15: Alarm names follow the pattern and cannot parse as composite names
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { NamingGenerator } from './naming.js';

/** Valid configNames: ^[a-z][a-z0-9-]*[a-z0-9]$, 2-40 chars. */
const validConfigName = fc
  .stringMatching(/^[a-z][a-z0-9-]*[a-z0-9]$/)
  .filter((s) => s.length >= 2 && s.length <= 40);

/** Valid stages: a single hyphen-free segment, as used in resource names. */
const validStage = fc.stringMatching(/^[a-z][a-z0-9]{0,11}$/);

/** Profile labels: lowercase segments, hyphens allowed inside. */
const validLabel = fc.stringMatching(/^[a-z][a-z0-9-]{0,18}[a-z0-9]$/);

describe('Property 15: Alarm names follow the pattern and cannot parse as composite names', () => {
  /**
   * **Validates: Requirements 11.8, 11.9**
   */
  it('speed and tool alarm names match their patterns, never parse as composite names, and never equal a per-profile alarm name', () => {
    fc.assert(
      fc.property(
        validStage,
        validConfigName,
        validConfigName,
        validLabel,
        (stage, configName, otherConfigName, label) => {
          const naming = new NamingGenerator(stage);
          const speed = naming.speedAlarmName(configName);
          const tool = naming.toolAlarmName(configName);

          expect(speed).toBe(`hecaton-${stage}-${configName}-speed-alarm`);
          expect(tool).toBe(`hecaton-${stage}-${configName}-tool-alarm`);

          expect(naming.parseCompositeAlarmName(speed)).toBeUndefined();
          expect(naming.parseCompositeAlarmName(tool)).toBeUndefined();

          const perProfile = naming.perProfileAlarmNames(otherConfigName, label);
          const legacy = naming.alarmNames(otherConfigName);
          const others = [
            ...Object.values(perProfile),
            ...Object.values(legacy),
            naming.compositeAlarmName(otherConfigName),
          ];
          for (const other of others) {
            expect(speed).not.toBe(other);
            expect(tool).not.toBe(other);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
