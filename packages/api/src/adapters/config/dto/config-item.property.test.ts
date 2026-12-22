import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { toConfigItemInput } from './config-item.dto.js';

function eventWithTags(tags: unknown): unknown {
  return {
    resultToken: 'token',
    invokingEvent: JSON.stringify({
      configurationItem: {
        resourceId: 'AROAEXAMPLE',
        resourceName: 'hecaton-dev-example-agent-role',
        configurationItemStatus: 'OK',
        configurationItemCaptureTime: '2025-01-01T00:00:00.000Z',
        tags,
      },
    }),
  };
}

// Feature: phase-3-drift-and-closeout, Property 3: The configuration item mapper accepts both tag shapes
describe('toConfigItemInput tag shapes (property)', () => {
  /**
   * **Validates: Requirements 2.3**
   */
  it('yields the same tags for a map and for a list of {key,value}', () => {
    const tagsArb = fc.dictionary(fc.stringMatching(/^[A-Za-z0-9:_./-]{1,30}$/), fc.string(), {
      maxKeys: 10,
    });
    fc.assert(
      fc.property(tagsArb, (tags) => {
        const list = Object.entries(tags).map(([key, value]) => ({ key, value }));
        const fromMap = toConfigItemInput(eventWithTags(tags));
        const fromList = toConfigItemInput(eventWithTags(list));
        expect(fromList.tags).toEqual(fromMap.tags);
      }),
      { numRuns: 100 },
    );
  });
});
