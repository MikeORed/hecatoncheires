import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { arbInvalidTelemetryConfig, arbTelemetryConfig } from '../test-generators/index.js';
import { parseTelemetryConfig } from './telemetry-config.schema.js';

describe('Property 19: Telemetry config validation', () => {
  /**
   * **Validates: Requirements 30.5, 34.2, 34.3, 34.4**
   */
  it('accepts every config built only from allowed parts', () => {
    fc.assert(
      fc.property(arbTelemetryConfig, (config) => {
        const result = parseTelemetryConfig(config);
        expect(result.status).toBe('ok');
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 30.5, 34.2, 34.3, 34.4**
   */
  it('rejects every invalid config with an issue path naming the offending entry', () => {
    fc.assert(
      fc.property(arbInvalidTelemetryConfig, ({ config, expectedPath }) => {
        const result = parseTelemetryConfig(config);
        expect(result.status).toBe('invalid');
        if (result.status === 'invalid') {
          expect(result.issues.map((issue) => issue.path)).toContain(expectedPath);
        }
      }),
      { numRuns: 100 },
    );
  });
});
