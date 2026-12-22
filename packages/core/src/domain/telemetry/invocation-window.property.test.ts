import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../errors/validation-error.js';
import { validateWindowQuery, type WindowLimits, type WindowQuery } from './invocation-window.js';

const NUM_RUNS = 200;
const MS_PER_DAY = 86_400_000;

const arbLimits: fc.Arbitrary<WindowLimits> = fc.record({
  maxWindowDays: fc.integer({ min: 1, max: 14 }),
  maxLimit: fc.integer({ min: 1, max: 1000 }),
});

const arbBadInstant = fc.constantFrom('', 'not-a-date', '2024-13-45T00:00:00Z', 'yesterday');

/** Instant as a parseable ISO string, or an unparseable string. */
const arbInstant = (ms: number): fc.Arbitrary<{ text: string; parsed: number | null }> =>
  fc.oneof(
    { weight: 8, arbitrary: fc.constant({ text: new Date(ms).toISOString(), parsed: ms }) },
    { weight: 1, arbitrary: arbBadInstant.map((text) => ({ text, parsed: null })) },
  );

const arbLimitValue = (maxLimit: number): fc.Arbitrary<number> =>
  fc.oneof(
    fc.integer({ min: -3, max: maxLimit + 3 }),
    fc.constantFrom(0, 1, maxLimit, maxLimit + 1),
    fc.double({ noDefaultInfinity: false }),
  );

const arbCase = arbLimits.chain((limits) =>
  fc
    .record({
      configName: fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 12 })),
      fromMs: fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 0, 1) }),
      deltaMs: fc.oneof(
        fc.integer({ min: -2 * MS_PER_DAY, max: (limits.maxWindowDays + 2) * MS_PER_DAY }),
        fc.constantFrom(
          0,
          1,
          -1,
          limits.maxWindowDays * MS_PER_DAY,
          limits.maxWindowDays * MS_PER_DAY + 1,
        ),
      ),
      limit: arbLimitValue(limits.maxLimit),
    })
    .chain((c) =>
      fc.tuple(arbInstant(c.fromMs), arbInstant(c.fromMs + c.deltaMs)).map(([from, to]) => ({
        limits,
        configName: c.configName,
        from,
        to,
        limit: c.limit,
      })),
    ),
);

describe('Property 12: The window validator accepts exactly the valid queries', () => {
  /**
   * **Validates: Requirements 6.6**
   */
  it('throws ValidationError iff the query violates a rule, otherwise returns', () => {
    fc.assert(
      fc.property(arbCase, ({ limits, configName, from, to, limit }) => {
        const query: WindowQuery = { configName, from: from.text, to: to.text, limit };

        const valid =
          configName.length > 0 &&
          from.parsed !== null &&
          to.parsed !== null &&
          to.parsed > from.parsed &&
          to.parsed - from.parsed <= limits.maxWindowDays * MS_PER_DAY &&
          Number.isInteger(limit) &&
          limit >= 1 &&
          limit <= limits.maxLimit;

        if (valid) {
          expect(() => validateWindowQuery(query, limits)).not.toThrow();
        } else {
          expect(() => validateWindowQuery(query, limits)).toThrow(ValidationError);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
