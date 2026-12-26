import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { findHygieneViolations } from './repo-hygiene.js';

const segment = fc.string({ maxLength: 12 }).filter((s) => !s.includes('/'));

/** File names that match the rule, near misses, and arbitrary names. */
const fileName = fc.oneof(
  segment.map((middle) => `.live-run-${middle}.log`),
  segment.map((middle) => `live-run-${middle}.log`),
  segment.map((middle) => `.live-run-${middle}.txt`),
  segment.map((middle) => `${middle}.live-run-x.log`),
  segment.map((middle) => `.live-run-${middle}.log.bak`),
  segment,
);

const directories = fc.array(segment, { maxLength: 4 });

describe('live-run-log rule', () => {
  it('is reported iff the last path segment matches /^\\.live-run-.*\\.log$/', () => {
    fc.assert(
      fc.property(directories, fileName, (dirs, name) => {
        const path = [...dirs, name].join('/');
        const reported = findHygieneViolations([path]).some((v) => v.rule === 'live-run-log');
        expect(reported).toBe(/^\.live-run-.*\.log$/.test(name));
      }),
      { numRuns: 200 },
    );
  });
});
