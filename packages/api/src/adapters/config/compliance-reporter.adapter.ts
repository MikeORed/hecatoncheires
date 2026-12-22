import { ConfigServiceClient, PutEvaluationsCommand } from '@aws-sdk/client-config-service';
import { InternalError, ValidationError } from '@hecaton/core';
import type {
  ComplianceReport,
  ComplianceReporterPort,
} from '../../ports/compliance-reporter.port.js';

const MAX_ANNOTATION_LENGTH = 256;

export class ConfigComplianceReporterAdapter implements ComplianceReporterPort {
  constructor(private readonly client: ConfigServiceClient) {}

  async report(input: ComplianceReport): Promise<void> {
    const orderingTimestamp = new Date(input.orderingTimestamp);
    if (Number.isNaN(orderingTimestamp.getTime())) {
      throw new ValidationError('Invalid compliance report', { fields: ['orderingTimestamp'] });
    }
    try {
      await this.client.send(
        new PutEvaluationsCommand({
          ResultToken: input.resultToken,
          Evaluations: [
            {
              ComplianceResourceType: input.resourceType,
              ComplianceResourceId: input.resourceId,
              ComplianceType: input.result,
              OrderingTimestamp: orderingTimestamp,
              ...(input.annotation !== undefined && input.annotation !== ''
                ? { Annotation: input.annotation.slice(0, MAX_ANNOTATION_LENGTH) }
                : {}),
            },
          ],
        }),
      );
    } catch (err) {
      throw new InternalError('Failed to report the compliance evaluation', {
        originalError: err instanceof Error ? err.constructor.name : 'UnknownError',
      });
    }
  }
}
