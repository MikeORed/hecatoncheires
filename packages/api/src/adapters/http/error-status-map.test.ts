import { describe, expect, it } from 'vitest';

import { errorStatusMap } from './error-status-map.js';

describe('errorStatusMap', () => {
  it.each(['BREAKER_ALARM_ACTIVE', 'BREAKER_TRIPPED'])('maps %s to 409', (code) => {
    expect(errorStatusMap[code]).toBe(409);
  });
});
