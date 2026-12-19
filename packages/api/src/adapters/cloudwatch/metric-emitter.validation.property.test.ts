import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { arbInvalidMetricDatum, arbMetricDatum, ValidationError } from '@hecaton/core';
import { CloudWatchMetricEmitterAdapter } from './metric-emitter.adapter.js';

// Feature: toolchain-refresh-and-adapter-ports, Property 6: Invalid datums are rejected before any request
describe('CloudWatchMetricEmitterAdapter validation (property)', () => {
  /**
   * **Validates: Requirements 13.2**
   */
  it('throws ValidationError and makes no client call when any datum is invalid', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbMetricDatum, { maxLength: 20 }),
        arbInvalidMetricDatum,
        fc.array(arbMetricDatum, { maxLength: 20 }),
        async (before, invalid, after) => {
          const send = vi.fn().mockResolvedValue({});
          const adapter = new CloudWatchMetricEmitterAdapter({
            send,
          } as unknown as CloudWatchClient);

          await expect(adapter.emit([...before, invalid, ...after])).rejects.toBeInstanceOf(
            ValidationError,
          );
          expect(send).not.toHaveBeenCalled();
        },
      ),
      { numRuns: 100 },
    );
  });
});
