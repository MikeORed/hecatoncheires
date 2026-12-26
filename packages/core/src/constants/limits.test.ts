import { describe, expect, it } from 'vitest';
import { AWS_MANAGED_POLICIES_PER_ROLE_MAX } from './limits.js';

describe('AWS_MANAGED_POLICIES_PER_ROLE_MAX', () => {
  it('equals the AWS default of 20 managed policies per role', () => {
    expect(AWS_MANAGED_POLICIES_PER_ROLE_MAX).toBe(20);
  });
});
