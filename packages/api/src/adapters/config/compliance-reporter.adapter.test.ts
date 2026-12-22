import { PutEvaluationsCommand } from '@aws-sdk/client-config-service';
import type { ConfigServiceClient } from '@aws-sdk/client-config-service';
import { InternalError, ValidationError } from '@hecaton/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigComplianceReporterAdapter } from './compliance-reporter.adapter.js';

describe('ConfigComplianceReporterAdapter', () => {
  const send = vi.fn();
  let adapter: ConfigComplianceReporterAdapter;
  const base = {
    resultToken: 'tok',
    resourceId: 'AROA1',
    resourceType: 'AWS::IAM::Role' as const,
    result: 'NON_COMPLIANT' as const,
    orderingTimestamp: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({});
    adapter = new ConfigComplianceReporterAdapter({ send } as unknown as ConfigServiceClient);
  });

  it('sends one PutEvaluations with the evaluation', async () => {
    await adapter.report({ ...base, annotation: 'missing-tag' });
    const cmd = send.mock.calls[0]?.[0] as PutEvaluationsCommand;
    expect(cmd).toBeInstanceOf(PutEvaluationsCommand);
    expect(cmd.input).toEqual({
      ResultToken: 'tok',
      Evaluations: [
        {
          ComplianceResourceType: 'AWS::IAM::Role',
          ComplianceResourceId: 'AROA1',
          ComplianceType: 'NON_COMPLIANT',
          OrderingTimestamp: new Date(base.orderingTimestamp),
          Annotation: 'missing-tag',
        },
      ],
    });
  });

  it('omits an empty annotation and truncates a long one to 256 characters', async () => {
    await adapter.report({ ...base, annotation: '' });
    await adapter.report({ ...base, annotation: 'x'.repeat(300) });
    const first = (send.mock.calls[0]?.[0] as PutEvaluationsCommand).input.Evaluations?.[0];
    const second = (send.mock.calls[1]?.[0] as PutEvaluationsCommand).input.Evaluations?.[0];
    expect(first).not.toHaveProperty('Annotation');
    expect(second?.Annotation).toHaveLength(256);
  });

  it('wraps an SDK failure in InternalError without the SDK message', async () => {
    send.mockRejectedValueOnce(new Error('secret detail'));
    const err = await adapter.report(base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect(JSON.stringify((err as InternalError).details)).not.toContain('secret detail');
  });

  it('rejects an invalid timestamp before any request', async () => {
    await expect(adapter.report({ ...base, orderingTimestamp: 'nope' })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(send).not.toHaveBeenCalled();
  });
});
