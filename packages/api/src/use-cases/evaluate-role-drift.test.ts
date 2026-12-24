import { describe, expect, it, vi } from 'vitest';
import { NamingGenerator } from '@hecaton/core';
import type { ConfigItemInput } from '../adapters/config/dto/config-item.dto.js';
import type { BusEmitterPort } from '../ports/index.js';
import { evaluateRoleDrift } from './evaluate-role-drift.js';
import { InMemoryComplianceReporter } from './test-support/in-memory-compliance-reporter.js';

const stage = 'dev';
const naming = new NamingGenerator(stage);
const roleName = naming.roleName('cfg');
const goodTags = naming.agentTags('cfg', { agentType: 'agentcore-managed' });
const boundary = `arn:aws:iam::123456789012:policy/${naming.agentBoundaryPolicyName('cfg')}`;
const now = (): Date => new Date('2025-01-01T00:00:00.000Z');

function item(overrides: Partial<ConfigItemInput> = {}): ConfigItemInput {
  return {
    resultToken: 'tok',
    resourceId: 'AROAXYZ',
    roleName,
    status: 'OK',
    captureTime: '2025-01-01T00:00:00.000Z',
    tags: { ...goodTags },
    permissionsBoundaryArn: boundary,
    ...overrides,
  };
}

function setup() {
  const reporter = new InMemoryComplianceReporter();
  const emit = vi.fn<BusEmitterPort['emit']>().mockResolvedValue(undefined);
  const busEmitter: BusEmitterPort = { emit, emitBatch: vi.fn().mockResolvedValue([]) };
  return { reporter, emit, deps: { reporter, busEmitter, stage, now } };
}

describe('evaluateRoleDrift', () => {
  it('reports COMPLIANT and emits nothing for a compliant role', async () => {
    const { reporter, emit, deps } = setup();
    await evaluateRoleDrift(item(), deps);
    expect(reporter.reports).toHaveLength(1);
    expect(reporter.reports[0]?.result).toBe('COMPLIANT');
    expect(emit).not.toHaveBeenCalled();
  });

  it('reports NOT_APPLICABLE for a deleted role and emits nothing', async () => {
    const { reporter, emit, deps } = setup();
    await evaluateRoleDrift(item({ status: 'ResourceDeleted' }), deps);
    expect(reporter.reports.map((r) => r.result)).toEqual(['NOT_APPLICABLE']);
    expect(emit).not.toHaveBeenCalled();
  });

  it('reports NON_COMPLIANT and emits one event without tag values', async () => {
    const { reporter, emit, deps } = setup();
    const managedKey = Object.keys(goodTags)[0] as string;
    const tags = { ...goodTags, [managedKey]: 'secret-value' };
    await evaluateRoleDrift(item({ tags, permissionsBoundaryArn: undefined }), deps);
    expect(reporter.reports[0]?.result).toBe('NON_COMPLIANT');
    expect(reporter.reports[0]?.annotation).toContain('missing-boundary');
    expect(emit).toHaveBeenCalledTimes(1);
    const event = emit.mock.calls[0]?.[0];
    expect(event?.detailType).toBe('drift.state-detected');
    expect(JSON.stringify(event)).not.toContain('secret-value');
  });

  it('summarizes a wrong boundary by code alone, without the policy name', async () => {
    const { reporter, emit, deps } = setup();
    await evaluateRoleDrift(
      item({ permissionsBoundaryArn: 'arn:aws:iam::123456789012:policy/secret-policy' }),
      deps,
    );
    expect(reporter.reports[0]?.result).toBe('NON_COMPLIANT');
    expect(reporter.reports[0]?.annotation).toBe('wrong-boundary');
    expect(JSON.stringify(emit.mock.calls[0]?.[0])).not.toContain('secret-policy');
  });

  it('propagates an emit failure after the report', async () => {
    const { reporter, emit, deps } = setup();
    emit.mockRejectedValue(new Error('bus down'));
    await expect(evaluateRoleDrift(item({ tags: {} }), deps)).rejects.toThrow('bus down');
    expect(reporter.reports).toHaveLength(1);
  });
});
