import { describe, expect, it } from 'vitest';
import { resolveAdminEmail } from '../../lib/config/admin-email.js';

describe('resolveAdminEmail', () => {
  it.each(['dev', 'prod'])('returns a valid address for %s', (stage) => {
    expect(resolveAdminEmail(stage, 'admin@example.com')).toBe('admin@example.com');
  });

  it.each(['dev', 'prod'])('throws for %s without a value', (stage) => {
    expect(() => resolveAdminEmail(stage, undefined)).toThrow(/adminEmail/);
    expect(() => resolveAdminEmail(stage, undefined)).toThrow(stage);
  });

  it('throws for an invalid value without echoing it', () => {
    const bad = 'not-an-address-zq9';
    let message = '';
    try {
      resolveAdminEmail('dev', bad);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('adminEmail');
    expect(message).toContain('dev');
    expect(message).not.toContain(bad);
  });

  it('returns undefined for itest with and without a value', () => {
    expect(resolveAdminEmail('itest', undefined)).toBeUndefined();
    expect(resolveAdminEmail('itest', 'admin@example.com')).toBeUndefined();
  });
});
