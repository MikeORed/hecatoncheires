import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOL_ACTION } from '../constants/index.js';
import { arbSensitiveToolCatalog } from '../test-generators/index.js';
import { resolveSensitiveToolCatalog } from './telemetry-config.schema.js';

describe('Property 3: Catalog resolution fills the default action', () => {
  /**
   * **Validates: Requirements 1.2, 1.3**
   */
  it('resolves an absent list to the empty catalog', () => {
    expect(resolveSensitiveToolCatalog({})).toEqual([]);
    expect(resolveSensitiveToolCatalog({ sensitiveTools: undefined })).toEqual([]);
  });

  /**
   * **Validates: Requirements 1.2, 1.3**
   */
  it('keeps order and patterns, keeps explicit actions, and defaults an absent action to notify', () => {
    expect(DEFAULT_TOOL_ACTION).toBe('notify');
    fc.assert(
      fc.property(arbSensitiveToolCatalog, (sensitiveTools) => {
        const resolved = resolveSensitiveToolCatalog({ sensitiveTools });
        expect(resolved).toHaveLength(sensitiveTools.length);
        sensitiveTools.forEach((entry, i) => {
          expect(resolved[i]?.pattern).toBe(entry.pattern);
          expect(resolved[i]?.action).toBe(entry.action ?? 'notify');
        });
      }),
      { numRuns: 100 },
    );
  });
});
