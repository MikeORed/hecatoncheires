import { describe, expect, it } from 'vitest';

import { formatActor, formatInstant } from './format.js';

describe('formatInstant', () => {
  it('shows an instant in UTC to the second', () => {
    expect(formatInstant('2026-12-24T03:52:51.878Z')).toBe('2026-12-24 03:52:51 UTC');
    expect(formatInstant('2026-12-22T18:48:43Z')).toBe('2026-12-22 18:48:43 UTC');
  });
  it('converts an offset to UTC', () => {
    expect(formatInstant('2026-12-24T05:00:00+02:00')).toBe('2026-12-24 03:00:00 UTC');
  });
  it('returns text that does not parse unchanged', () => {
    expect(formatInstant('soon')).toBe('soon');
  });
});

describe('formatActor', () => {
  it('shortens a user or machine sub', () => {
    expect(formatActor('user:0a1b2c3d-4e5f-6789-abcd-ef0123456789')).toBe('user 0a1b2c3d…');
    expect(formatActor('machine:abc')).toBe('machine abc');
  });
  it('keeps a legacy actor as it is', () => {
    expect(formatActor('onboard-agent-grant.mjs')).toBe('onboard-agent-grant.mjs');
  });
});
