import { DETECTION_DEFAULTS } from '@hecaton/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  resolveDetectionThresholds,
  type DetectionContextValues,
  type DetectionThresholdsOverride,
} from '../../lib/config/detection-thresholds.js';

/** A present value or undefined. Includes small numbers so that distinct sources can differ. */
const maybe = fc.option(fc.integer({ min: 1, max: 100_000 }), { nil: undefined });

const seedArb: fc.Arbitrary<DetectionThresholdsOverride | undefined> = fc.option(
  fc.record({
    speed: fc.option(fc.record({ threshold: maybe, periodSeconds: maybe }), { nil: undefined }),
    tool: fc.option(fc.record({ threshold: maybe, periodSeconds: maybe }), { nil: undefined }),
  }),
  { nil: undefined },
);

const contextArb: fc.Arbitrary<DetectionContextValues> = fc.record({
  speedThreshold: maybe,
  speedPeriodSeconds: maybe,
  toolThreshold: maybe,
  toolPeriodSeconds: maybe,
});

describe('Property 13: A threshold resolves from the seed, then the context, then the default', () => {
  /**
   * **Validates: Requirements 10.2**
   */
  it('resolves each of the four fields as seed ?? context ?? default', () => {
    fc.assert(
      fc.property(seedArb, contextArb, (seed, context) => {
        const result = resolveDetectionThresholds(seed, context);

        expect(result.speed.threshold).toBe(
          seed?.speed?.threshold ?? context.speedThreshold ?? DETECTION_DEFAULTS.speed.threshold,
        );
        expect(result.speed.periodSeconds).toBe(
          seed?.speed?.periodSeconds ??
            context.speedPeriodSeconds ??
            DETECTION_DEFAULTS.speed.periodSeconds,
        );
        expect(result.tool.threshold).toBe(
          seed?.tool?.threshold ?? context.toolThreshold ?? DETECTION_DEFAULTS.tool.threshold,
        );
        expect(result.tool.periodSeconds).toBe(
          seed?.tool?.periodSeconds ??
            context.toolPeriodSeconds ??
            DETECTION_DEFAULTS.tool.periodSeconds,
        );
      }),
      { numRuns: 200 },
    );
  });

  /**
   * **Validates: Requirements 10.2**
   */
  it('returns the defaults when seed and context are both empty', () => {
    expect(resolveDetectionThresholds(undefined, {})).toEqual(DETECTION_DEFAULTS);
  });
});
