import { describe, it, expect } from 'vitest';

import { GrantShapeRequestSchema } from './grant-shape.request.js';
import { RearmBreakerRequestSchema } from './rearm-breaker.request.js';
import { RevokeShapeRequestSchema } from './revoke-shape.request.js';

const AGENT_ID = '01912345-6789-7abc-8def-0123456789ab';

function unrecognizedKeys(result: { success: boolean; error?: { issues: unknown[] } }): string[] {
  return (result.error?.issues ?? []).flatMap((issue) => {
    const i = issue as { code: string; keys?: string[] };
    return i.code === 'unrecognized_keys' ? (i.keys ?? []) : [];
  });
}

describe('strict request schemas', () => {
  const grant = { agentId: AGENT_ID, shapeName: 'core-invocation', parameters: {} };
  const rearm = { agentId: AGENT_ID, reason: 'quota raised' };
  const revoke = { agentId: AGENT_ID, grantId: 'grant-1' };

  it('accepts valid bodies without an actor field', () => {
    expect(GrantShapeRequestSchema.safeParse(grant).success).toBe(true);
    expect(RearmBreakerRequestSchema.safeParse(rearm).success).toBe(true);
    expect(RevokeShapeRequestSchema.safeParse(revoke).success).toBe(true);
  });

  it('rejects grantedBy on a grant with an unrecognized_keys issue naming it', () => {
    const result = GrantShapeRequestSchema.safeParse({ ...grant, grantedBy: 'x' });
    expect(result.success).toBe(false);
    expect(unrecognizedKeys(result)).toEqual(['grantedBy']);
  });

  it('rejects requestedBy on a re-arm with an unrecognized_keys issue naming it', () => {
    const result = RearmBreakerRequestSchema.safeParse({ ...rearm, requestedBy: 'x' });
    expect(result.success).toBe(false);
    expect(unrecognizedKeys(result)).toEqual(['requestedBy']);
  });

  it('rejects any other unknown key on a revoke', () => {
    const result = RevokeShapeRequestSchema.safeParse({ ...revoke, extra: 1 });
    expect(result.success).toBe(false);
    expect(unrecognizedKeys(result)).toEqual(['extra']);
  });
});
