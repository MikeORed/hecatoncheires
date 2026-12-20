import { describe, it, expect } from 'vitest';

import { deriveGrantId } from './grant-id.js';

describe('deriveGrantId', () => {
  it('writes the first 128 bits of the SHA-256 of the key as a version 7 UUID', () => {
    // FIPS 180-2 vectors. SHA-256('abc') starts ba7816bf8f01cfea414140de5dae2223: nibble 12 (c)
    // becomes 7 and nibble 16 (4) becomes 8. SHA-256('') starts e3b0c44298fc1c149afbf4c8996fb924:
    // nibble 12 (1) becomes 7 and nibble 16 (9) is already a valid variant.
    expect(deriveGrantId('abc')).toBe('ba7816bf-8f01-7fea-8141-40de5dae2223');
    expect(deriveGrantId('')).toBe('e3b0c442-98fc-7c14-9afb-f4c8996fb924');
  });
});
