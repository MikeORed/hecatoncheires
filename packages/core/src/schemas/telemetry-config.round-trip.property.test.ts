import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { arbTelemetryConfig } from '../test-generators/index.js';
import { parseTelemetryConfig } from './telemetry-config.schema.js';

describe('Property 1: Telemetry_Config parse round trip', () => {
  /**
   * **Validates: Requirements 1.8**
   */
  it('parsing the JSON of a parsed config gives an equal value, including sensitiveTools', () => {
    fc.assert(
      fc.property(arbTelemetryConfig, (config) => {
        const first = parseTelemetryConfig(config);
        expect(first.status).toBe('ok');
        if (first.status !== 'ok') return;

        const second = parseTelemetryConfig(JSON.parse(JSON.stringify(first.value)));
        expect(second.status).toBe('ok');
        if (second.status !== 'ok') return;

        expect(second.value).toEqual(first.value);
        expect(second.value.sensitiveTools).toEqual(first.value.sensitiveTools);
      }),
      { numRuns: 100 },
    );
  });
});
