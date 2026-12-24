import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NamingGenerator } from '@hecaton/core';
import type { OpsEvent } from '@hecaton/core';

import { handler } from './evaluate-role-drift.event.js';
import { InMemoryComplianceReporter } from '../use-cases/test-support/in-memory-compliance-reporter.js';

vi.mock('../shared/dependencies.js', () => ({
  getRoleDriftDependencies: vi.fn(),
}));

import { getRoleDriftDependencies } from '../shared/dependencies.js';

const STAGE = 'dev';
const naming = new NamingGenerator(STAGE);
const ROLE_NAME = naming.roleName('example');
const COMPLIANT_TAGS = naming.agentTags('example', { agentType: 'agentcore-managed' });
const BOUNDARY = `arn:aws:iam::123456789012:policy/${naming.agentBoundaryPolicyName('example')}`;

function configEvent(overrides: {
  status?: string;
  tags?: Record<string, string>;
  boundary?: string;
}): unknown {
  return {
    resultToken: 'token-1',
    invokingEvent: JSON.stringify({
      configurationItem: {
        resourceId: 'AROAEXAMPLE',
        resourceName: ROLE_NAME,
        configurationItemStatus: overrides.status ?? 'OK',
        configurationItemCaptureTime: '2025-01-01T00:00:00.000Z',
        tags: overrides.tags ?? COMPLIANT_TAGS,
        configuration: {
          permissionsBoundary: { permissionsBoundaryArn: overrides.boundary ?? BOUNDARY },
        },
      },
    }),
  };
}

describe('evaluate-role-drift.event handler', () => {
  let reporter: InMemoryComplianceReporter;
  let emitted: OpsEvent[];
  let emitFailure: Error | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    reporter = new InMemoryComplianceReporter();
    emitted = [];
    emitFailure = undefined;
    const busEmitter = {
      emit: async (event: OpsEvent): Promise<void> => {
        if (emitFailure !== undefined) throw emitFailure;
        emitted.push(event);
      },
      emitBatch: async () => [],
    };
    vi.mocked(getRoleDriftDependencies).mockReturnValue({
      busEmitter,
      reporter,
      stage: STAGE,
    });
  });

  it('fails the invocation on a malformed event and logs field names only', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secret = 'SECRET-TAG-VALUE';
    const bad = {
      resultToken: 'token-1',
      invokingEvent: JSON.stringify({
        configurationItem: {
          resourceId: 'AROAEXAMPLE',
          resourceName: ROLE_NAME,
          configurationItemStatus: 'OK',
          configurationItemCaptureTime: 'not-a-date',
          tags: { owner: secret },
        },
      }),
    };

    await expect(handler(bad)).rejects.toThrow();

    expect(reporter.reports).toHaveLength(0);
    expect(emitted).toHaveLength(0);
    expect(spy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(spy.mock.calls[0]);
    expect(logged).toContain('configurationItemCaptureTime');
    expect(logged).not.toContain(secret);
    spy.mockRestore();
  });

  it('fails the invocation after the report when the emit fails', async () => {
    emitFailure = new Error('bus unavailable');
    const tags = { ...COMPLIANT_TAGS };
    delete tags[Object.keys(tags)[0]!];

    await expect(handler(configEvent({ tags }))).rejects.toBe(emitFailure);

    expect(reporter.reports).toHaveLength(1);
    expect(reporter.reports[0]!.result).toBe('NON_COMPLIANT');
  });

  it('reports NOT_APPLICABLE and emits nothing for a deleted role', async () => {
    await handler(configEvent({ status: 'ResourceDeleted' }));

    expect(reporter.reports).toHaveLength(1);
    expect(reporter.reports[0]!.result).toBe('NOT_APPLICABLE');
    expect(emitted).toHaveLength(0);
  });

  it('reports COMPLIANT and emits nothing for a compliant role', async () => {
    await handler(configEvent({}));

    expect(reporter.reports).toHaveLength(1);
    expect(reporter.reports[0]!.result).toBe('COMPLIANT');
    expect(emitted).toHaveLength(0);
  });
});
