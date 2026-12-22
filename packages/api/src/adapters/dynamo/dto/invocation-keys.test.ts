import { describe, it, expect } from 'vitest';
import { buildInvocationKeys, InvocationKeyError } from './invocation-keys.js';
import { buildEnvelope } from './store-envelope.js';

const base = { configName: 'cfg', requestId: 'req-1', occurredAt: '2025-03-04T05:06:07Z' };

describe('buildInvocationKeys', () => {
  it('builds the documented key format', () => {
    expect(buildInvocationKeys(base)).toEqual({
      pk: 'INV#cfg#2025-03-04',
      sk: 'INV#2025-03-04T05:06:07.000Z#req-1',
      gsi1pk: 'REQ#req-1',
      gsi1sk: 'INV#2025-03-04T05:06:07.000Z',
    });
  });

  it('is deterministic and normalizes fractional seconds', () => {
    const a = buildInvocationKeys(base);
    const b = buildInvocationKeys({ ...base, occurredAt: '2025-03-04T05:06:07.000Z' });
    expect(b).toEqual(a);
  });

  it('sorts earlier instants first and separates equal instants by requestId', () => {
    const early = buildInvocationKeys(base);
    const late = buildInvocationKeys({ ...base, occurredAt: '2025-03-04T05:06:07.001Z' });
    const other = buildInvocationKeys({ ...base, requestId: 'req-2' });
    expect(early.sk < late.sk).toBe(true);
    expect(other.sk).not.toBe(early.sk);
  });

  it('throws InvocationKeyError naming occurredAt, without the value', () => {
    try {
      buildInvocationKeys({ ...base, occurredAt: 'not-a-date' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(InvocationKeyError);
      const err = e as InvocationKeyError;
      expect(err.code).toBe('INVOCATION_KEY_INVALID');
      expect(err.details).toEqual({ field: 'occurredAt' });
      expect(err.message).not.toContain('not-a-date');
    }
  });

  it('rejects the separator in configName and requestId', () => {
    expect(() => buildInvocationKeys({ ...base, configName: 'a#b' })).toThrow(InvocationKeyError);
    const err = (() => {
      try {
        buildInvocationKeys({ ...base, requestId: 'x#y' });
      } catch (e) {
        return e as InvocationKeyError;
      }
      return undefined;
    })();
    expect(err?.details).toEqual({ field: 'requestId' });
    expect(err?.message).not.toContain('x#y');
  });
});

describe('buildEnvelope', () => {
  it('carries generic attributes and the gsi keys', () => {
    expect(
      buildEnvelope({
        entityType: 'invocation',
        ctx: 'telemetry',
        pk: 'p',
        sk: 's',
        gsi1: { pk: 'g', sk: 'h' },
        ttl: 10,
      }),
    ).toEqual({
      pk: 'p',
      sk: 's',
      gsi1pk: 'g',
      gsi1sk: 'h',
      entityType: 'invocation',
      ctx: 'telemetry',
      schemaVersion: 1,
      ttl: 10,
    });
  });
});
