import { createDriftStateDetectedEvent, evaluateRoleCompliance } from '@hecaton/core';
import type { RoleComplianceFinding } from '@hecaton/core';
import type { ConfigItemInput } from '../adapters/config/dto/config-item.dto.js';
import type { BusEmitterPort, ComplianceReporterPort } from '../ports/index.js';

export interface EvaluateRoleDriftDependencies {
  reporter: ComplianceReporterPort;
  busEmitter: BusEmitterPort;
  stage: string;
  now: () => Date;
}

const ANNOTATION_MAX = 256;
const NOT_EVALUATED_STATUSES: ReadonlySet<string> = new Set([
  'ResourceDeleted',
  'ResourceNotRecorded',
]);

/** `code:tagKey` per finding, joined by `, `. Codes and tag keys only; never a tag value. */
function summarize(findings: readonly RoleComplianceFinding[]): string {
  return findings
    .map((f) =>
      f.code === 'missing-boundary' || f.code === 'wrong-boundary'
        ? f.code
        : `${f.code}:${f.tagKey}`,
    )
    .join(', ');
}

/**
 * Evaluate-role-drift use-case.
 *
 * A deleted or not-recorded item is reported NOT_APPLICABLE and nothing else happens. Otherwise
 * the verdict of `evaluateRoleCompliance` is reported to AWS Config first, so Config holds the
 * result even when the emit fails. Only a NON_COMPLIANT verdict emits `drift.state-detected`.
 * An emit failure propagates after the report, so Config retries the invocation (the report is
 * idempotent; a duplicate event is accepted).
 */
export async function evaluateRoleDrift(
  item: ConfigItemInput,
  deps: EvaluateRoleDriftDependencies,
): Promise<void> {
  const base = {
    resultToken: item.resultToken,
    resourceId: item.resourceId,
    resourceType: 'AWS::IAM::Role',
    orderingTimestamp: item.captureTime,
  } as const;

  if (NOT_EVALUATED_STATUSES.has(item.status)) {
    await deps.reporter.report({ ...base, result: 'NOT_APPLICABLE' });
    return;
  }

  const verdict = evaluateRoleCompliance({
    stage: deps.stage,
    roleName: item.roleName,
    tags: item.tags,
    permissionsBoundaryArn: item.permissionsBoundaryArn,
  });

  const summary = summarize(verdict.findings);
  await deps.reporter.report({
    ...base,
    result: verdict.result,
    ...(summary === '' ? {} : { annotation: summary.slice(0, ANNOTATION_MAX) }),
  });

  if (verdict.result !== 'NON_COMPLIANT' || verdict.configName === undefined) return;

  const event = createDriftStateDetectedEvent({
    roleName: item.roleName,
    configName: verdict.configName,
    findings: verdict.findings.map((f) => ({ ...f })),
    summary,
    timestamp: deps.now().toISOString(),
  });
  await deps.busEmitter.emit(event);
}
