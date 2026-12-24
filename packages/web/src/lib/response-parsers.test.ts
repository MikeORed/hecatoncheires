import { describe, expect, it } from 'vitest';

import {
  breakerFixture,
  fleetFixture,
  grantFixture,
  invocationFixture,
} from '../test-support/fixtures.js';
import {
  parseBreakers,
  parseFleet,
  parseGrantResult,
  parseInvocation,
  parseInvocationPage,
  parseRevokeResult,
} from './response-parsers.js';

const grantResult = {
  agentId: 'a',
  grantId: 'g',
  configName: 'alpha',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-12-24T09:00:00.000Z',
  grantedBy: 'user:abc',
};
const revokeResult = { agentId: 'a', configName: 'alpha', grantId: 'g', operation: 'revoked' };

describe('response parsers', () => {
  it.each([
    ['fleet', parseFleet, fleetFixture, 'agentId'],
    ['breakers', parseBreakers, [breakerFixture], 'alarmLookup'],
    ['grant result', parseGrantResult, grantResult, 'grantedBy'],
    ['revoke result', parseRevokeResult, revokeResult, 'operation'],
    ['invocation', parseInvocation, invocationFixture, 'requestId'],
    [
      'invocation page',
      parseInvocationPage,
      { records: [invocationFixture], nextCursor: null },
      'nextCursor',
    ],
  ] as const)(
    '%s: accepts a valid example and an extra field, rejects a missing one',
    (_n, parse, valid, field) => {
      expect(parse(valid).ok).toBe(true);
      const withExtra = Array.isArray(valid)
        ? valid.map((v) => ({ ...v, added: 1 }))
        : { ...valid, added: 1 };
      expect(parse(withExtra).ok).toBe(true);
      const drop = (o: object): object => {
        const { [field]: _gone, ...rest } = o as Record<string, unknown>;
        return rest;
      };
      const broken = Array.isArray(valid) ? valid.map(drop) : drop(valid);
      const r = parse(broken);
      expect(r.ok).toBe(false);
    },
  );

  it('keeps grants from core GrantRecordSchema', () => {
    expect(
      parseFleet([{ ...fleetFixture[0], grants: [{ ...grantFixture, grantedBy: '' }] }]).ok,
    ).toBe(false);
  });
});
