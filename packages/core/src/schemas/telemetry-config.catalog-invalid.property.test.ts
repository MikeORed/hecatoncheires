import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbInvalidSensitiveToolCatalog, arbTelemetryConfig } from '../test-generators/index.js';
import { parseTelemetryConfig } from './telemetry-config.schema.js';

describe('Property 2: Invalid catalogs are rejected and name the entry', () => {
  /**
   * **Validates: Requirements 1.5, 1.6**
   */
  it('rejects every invalid catalog with an issue path naming the mutated entry', () => {
    fc.assert(
      fc.property(
        arbTelemetryConfig,
        arbInvalidSensitiveToolCatalog(),
        (config, { sensitiveTools, expectedPath }) => {
          const result = parseTelemetryConfig({ ...config, sensitiveTools });
          expect(result.status).toBe('invalid');
          if (result.status === 'invalid') {
            const paths = result.issues.map((issue) => issue.path);
            expect(paths).toContain(expectedPath);
            expect(paths.some((path) => path.startsWith('sensitiveTools'))).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
