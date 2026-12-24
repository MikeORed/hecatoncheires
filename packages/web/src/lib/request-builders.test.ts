import { ValidationError } from '@hecaton/core';
import { describe, expect, it } from 'vitest';

import {
  GRANT_EXPIRY_PRESETS,
  buildGrantShapeBody,
  buildInvocationWindowQuery,
  buildRevokeShapeBody,
} from './request-builders.js';

const agentId = '0b0a2f0e-7a5e-4c43-9a4f-0d2b8a1f6e11';
const now = new Date('2026-12-24T10:00:00.000Z');
const base = { agentId, expiry: 'none' as const, now };

describe('buildGrantShapeBody', () => {
  it('sends empty parameters for core-invocation', () => {
    expect(buildGrantShapeBody({ ...base, shapeName: 'core-invocation', parameters: {} })).toEqual({
      agentId,
      shapeName: 'core-invocation',
      parameters: {},
    });
  });

  it('sends both parameters for s3-prefix-read', () => {
    const parameters = { bucketArn: 'arn:aws:s3:::b', prefix: 'p/' };
    expect(buildGrantShapeBody({ ...base, shapeName: 's3-prefix-read', parameters })).toEqual({
      agentId,
      shapeName: 's3-prefix-read',
      parameters,
    });
  });

  it('refuses a missing, an empty and an extra parameter', () => {
    const b = { ...base, shapeName: 's3-prefix-read' };
    expect(() => buildGrantShapeBody({ ...b, parameters: { bucketArn: 'x' } })).toThrow(
      ValidationError,
    );
    expect(() => buildGrantShapeBody({ ...b, parameters: { bucketArn: 'x', prefix: '' } })).toThrow(
      ValidationError,
    );
    expect(() =>
      buildGrantShapeBody({ ...b, parameters: { bucketArn: 'x', prefix: 'p', extra: 'e' } }),
    ).toThrow(ValidationError);
  });

  it('refuses an unknown shape', () => {
    expect(() => buildGrantShapeBody({ ...base, shapeName: 'nope', parameters: {} })).toThrow(
      ValidationError,
    );
  });

  it.each(GRANT_EXPIRY_PRESETS.filter((p) => p.ms !== null))(
    'computes expiresAt for %j from now',
    (preset) => {
      const body = buildGrantShapeBody({
        ...base,
        shapeName: 'core-invocation',
        parameters: {},
        expiry: preset.id,
      });
      expect(body.expiresAt).toBe(new Date(now.getTime() + (preset.ms as number)).toISOString());
    },
  );

  it('sets no expiresAt and no grantedBy', () => {
    const body = buildGrantShapeBody({ ...base, shapeName: 'core-invocation', parameters: {} });
    expect(body).not.toHaveProperty('expiresAt');
    expect(body).not.toHaveProperty('grantedBy');
  });
});

describe('buildRevokeShapeBody', () => {
  it('has exactly agentId and grantId', () => {
    expect(buildRevokeShapeBody('a', 'g')).toEqual({ agentId: 'a', grantId: 'g' });
  });
});

describe('buildInvocationWindowQuery', () => {
  it('formats times as ISO strings', () => {
    expect(
      buildInvocationWindowQuery({
        configName: 'c',
        from: new Date('2026-12-24T09:00:00Z'),
        to: now,
      }),
    ).toEqual({
      configName: 'c',
      from: '2026-12-24T09:00:00.000Z',
      to: '2026-12-24T10:00:00.000Z',
    });
  });
  it('refuses from after to, and an empty window, as the API does', () => {
    expect(() =>
      buildInvocationWindowQuery({ configName: 'c', from: now, to: new Date(now.getTime() - 1) }),
    ).toThrow(ValidationError);
    expect(() => buildInvocationWindowQuery({ configName: 'c', from: now, to: now })).toThrow(
      'The window end must be after its start',
    );
  });
  it('accepts exactly 7 days and refuses one millisecond more', () => {
    const week = 7 * 86_400_000;
    const from = new Date(now.getTime() - week);
    expect(buildInvocationWindowQuery({ configName: 'c', from, to: now }).from).toBe(
      from.toISOString(),
    );
    expect(() =>
      buildInvocationWindowQuery({ configName: 'c', from: new Date(from.getTime() - 1), to: now }),
    ).toThrow(/longer than 7 days/);
  });
  it('passes a cursor', () => {
    expect(
      buildInvocationWindowQuery({
        configName: 'c',
        from: new Date(now.getTime() - 1),
        to: now,
        cursor: 'k',
      }).cursor,
    ).toBe('k');
  });
});
