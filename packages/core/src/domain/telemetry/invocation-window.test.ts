import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../errors/validation-error.js';
import { InvocationNotFoundError } from '../../errors/invocation-not-found-error.js';
import { DomainError } from '../../errors/domain-error.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { compareInvocations, validateWindowQuery, type WindowQuery } from './invocation-window.js';

const limits = { maxWindowDays: 7, maxLimit: 500 };
const base: WindowQuery = {
  configName: 'cfg',
  from: '2025-01-01T00:00:00.000Z',
  to: '2025-01-02T00:00:00.000Z',
  limit: 100,
};

function inv(occurredAt: string, requestId: string): EnrichedInvocation {
  return { occurredAt, requestId } as unknown as EnrichedInvocation;
}

function failure(query: WindowQuery): ValidationError {
  try {
    validateWindowQuery(query, limits);
  } catch (e) {
    expect(e).toBeInstanceOf(ValidationError);
    return e as ValidationError;
  }
  throw new Error('expected ValidationError');
}

describe('validateWindowQuery', () => {
  it('accepts a valid query and the exact maximum span and limit', () => {
    expect(() => validateWindowQuery(base, limits)).not.toThrow();
    expect(() =>
      validateWindowQuery({ ...base, to: '2025-01-08T00:00:00.000Z', limit: 500 }, limits),
    ).not.toThrow();
  });

  it.each([
    ['configName', { configName: '' }],
    ['from', { from: 'nope' }],
    ['to', { to: 'nope' }],
    ['to', { to: '2025-01-01T00:00:00.000Z' }],
    ['to', { to: '2025-01-08T00:00:00.001Z' }],
    ['limit', { limit: 0 }],
    ['limit', { limit: 501 }],
    ['limit', { limit: 1.5 }],
  ])('rejects invalid %s', (field, override) => {
    const err = failure({ ...base, ...override });
    expect(err.details).toEqual({ field });
  });

  it('never puts the offending value in the error', () => {
    const err = failure({ ...base, from: 'secret-value-123' });
    expect(JSON.stringify(err.details)).not.toContain('secret-value-123');
    expect(err.message).not.toContain('secret-value-123');
  });
});

describe('compareInvocations', () => {
  it('orders by instant, not by string', () => {
    const a = inv('2025-01-01T00:00:00Z', 'b');
    const b = inv('2025-01-01T00:00:00.500Z', 'a');
    expect(compareInvocations(a, b)).toBeLessThan(0);
    expect(compareInvocations(b, a)).toBeGreaterThan(0);
  });

  it('breaks ties by requestId and returns 0 for equal keys', () => {
    const t = '2025-01-01T00:00:00.000Z';
    expect(compareInvocations(inv(t, 'a'), inv(t, 'b'))).toBeLessThan(0);
    expect(compareInvocations(inv(t, 'ab'), inv(t, 'a'))).toBeGreaterThan(0);
    expect(compareInvocations(inv(t, 'a'), inv(t, 'a'))).toBe(0);
  });
});

describe('InvocationNotFoundError', () => {
  it('has code INVOCATION_NOT_FOUND', () => {
    const e = new InvocationNotFoundError('missing');
    expect(e).toBeInstanceOf(DomainError);
    expect(e.code).toBe('INVOCATION_NOT_FOUND');
  });
});
