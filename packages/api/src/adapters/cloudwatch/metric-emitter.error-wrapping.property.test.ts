import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { arbMetricDatum, InternalError } from '@hecaton/core';
import { CloudWatchMetricEmitterAdapter } from './metric-emitter.adapter.js';

// Feature: toolchain-refresh-and-adapter-ports, Property 3: Adapter failures are wrapped and keep the cause (emitter half)
describe('CloudWatchMetricEmitterAdapter error wrapping (property)', () => {
  /**
   * **Validates: Requirements 13.6**
   */
  it('wraps any client failure in InternalError that carries the original message', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbMetricDatum, { minLength: 1, maxLength: 10 }),
        fc.string(),
        async (data, message) => {
          const send = vi.fn().mockRejectedValue(new Error(message));
          const adapter = new CloudWatchMetricEmitterAdapter({
            send,
          } as unknown as CloudWatchClient);

          const error = await adapter.emit(data).then(
            () => undefined,
            (e: unknown) => e,
          );

          expect(error).toBeInstanceOf(InternalError);
          expect(JSON.stringify((error as InternalError).details)).toContain(
            JSON.stringify(message).slice(1, -1),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
