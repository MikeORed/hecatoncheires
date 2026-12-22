import type { RoleComplianceResult } from '@hecaton/core';

export interface ComplianceReport {
  /** The `resultToken` of the AWS Config rule invocation. */
  readonly resultToken: string;
  readonly resourceId: string;
  readonly resourceType: 'AWS::IAM::Role';
  readonly result: RoleComplianceResult;
  /** Up to 256 characters, finding codes only. */
  readonly annotation?: string;
  /** The configuration item capture time, an ISO datetime. */
  readonly orderingTimestamp: string;
}

export interface ComplianceReporterPort {
  /**
   * Reports one evaluation to AWS Config. Idempotent for the same token and resource.
   * Throws `InternalError` when the request fails, and `ValidationError`, before any request,
   * when `orderingTimestamp` is not a valid datetime.
   */
  report(input: ComplianceReport): Promise<void>;
}
