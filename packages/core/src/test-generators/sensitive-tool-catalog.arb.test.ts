import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseTelemetryConfig } from '../schemas/index.js';
import { arbEnrichedInvocation } from './enriched-invocation.arb.js';
import {
  INVALID_CATALOG_KINDS,
  arbInvalidSensitiveToolCatalog,
  arbSensitiveToolCatalog,
  arbToolPattern,
} from './sensitive-tool-catalog.arb.js';
import { arbTelemetryConfig } from './telemetry-config.arb.js';

const BASE = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: false },
    metrics: { enabled: true },
  },
  metricProjections: [],
};

describe('sensitive tool catalog generators', () => {
  it('generates catalogs that the config schema accepts', () => {
    fc.assert(
      fc.property(arbSensitiveToolCatalog, (sensitiveTools) => {
        expect(parseTelemetryConfig({ ...BASE, sensitiveTools }).status).toBe('ok');
      }),
    );
  });

  it('reaches `*` and regex characters in patterns', () => {
    const joined = fc.sample(arbToolPattern, { numRuns: 300, seed: 1 }).join('');
    for (const ch of ['*', '.', '?', '[', ']', '(', ')', '+', '^', '$', '|', '\\']) {
      expect(joined).toContain(ch);
    }
  });

  it('generates each invalid kind, and the config is rejected at the named path', () => {
    for (const kind of INVALID_CATALOG_KINDS) {
      fc.assert(
        fc.property(arbInvalidSensitiveToolCatalog([kind]), (sample) => {
          const result = parseTelemetryConfig({ ...BASE, sensitiveTools: sample.sensitiveTools });
          expect(result.status).toBe('invalid');
          if (result.status === 'invalid') {
            expect(result.issues.map((i) => i.path)).toContain(sample.expectedPath);
          }
        }),
        { numRuns: 30 },
      );
    }
  });

  it('puts a catalog in some telemetry configs', () => {
    const configs = fc.sample(arbTelemetryConfig, { numRuns: 100, seed: 2 });
    expect(configs.some((c) => c.sensitiveTools !== undefined)).toBe(true);
    expect(configs.some((c) => c.sensitiveTools === undefined)).toBe(true);
  });

  it('produces tool counts present or absent, summing to at most toolUseCount', () => {
    const records = fc.sample(arbEnrichedInvocation, { numRuns: 200, seed: 3 });
    expect(records.some((r) => r.notifyToolCount === undefined)).toBe(true);
    for (const r of records) {
      expect(r.toolUseCount).toBeGreaterThanOrEqual(r.toolNames.length);
      expect('notifyToolCount' in r).toBe('tripToolCount' in r);
      if (r.notifyToolCount !== undefined && r.tripToolCount !== undefined) {
        expect(r.notifyToolCount + r.tripToolCount).toBeLessThanOrEqual(r.toolUseCount);
      }
    }
    expect(records.some((r) => (r.notifyToolCount ?? 0) > 0)).toBe(true);
  });
});
