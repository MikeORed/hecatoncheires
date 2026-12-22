import type {
  ComplianceReport,
  ComplianceReporterPort,
} from '../../ports/compliance-reporter.port.js';

/**
 * In-memory ComplianceReporterPort for use-case tests. Test-only: no handler imports it, so it
 * never reaches a Lambda bundle. Records every report in call order. `failWith` makes the next
 * `report` calls reject.
 */
export class InMemoryComplianceReporter implements ComplianceReporterPort {
  readonly reports: ComplianceReport[] = [];
  failWith: Error | undefined;

  async report(input: ComplianceReport): Promise<void> {
    if (this.failWith !== undefined) throw this.failWith;
    this.reports.push(input);
  }
}
