import type { RawInvocationRecord } from '../../schemas/raw-invocation-record.schema.js';
import type { GuardrailOutcome } from '../../types/index.js';

export interface GuardrailOutcomeResult {
  outcome: GuardrailOutcome;
  guardrailId: string | null;
  interventionFilterTypes: string[];
}

type GuardrailTrace = NonNullable<
  NonNullable<NonNullable<RawInvocationRecord['output']['outputBodyJson']>['trace']>['guardrail']
>;
type Assessment = NonNullable<GuardrailTrace['outputAssessments']>[number][string];

function collectAssessments(record: RawInvocationRecord): Assessment[] {
  const guardrail = record.output.outputBodyJson?.trace?.guardrail;
  if (guardrail === undefined) return [];
  const result: Assessment[] = [];
  if (guardrail.inputAssessment !== undefined) {
    result.push(...Object.values(guardrail.inputAssessment));
  }
  for (const entry of guardrail.outputAssessments ?? []) {
    result.push(...Object.values(entry));
  }
  return result;
}

/**
 * Derives the guardrail outcome from a raw invocation record (Requirement 29.3).
 * Rules, in order: `unknown` without an output body; `blocked` on stopReason
 * `guardrail_intervened` or any BLOCKED filter; `observed` on a detected filter
 * with action NONE; `passed` when a guardrail trace exists; otherwise `none`.
 * `guardrailId` is the first applied guardrail id found, `interventionFilterTypes`
 * the distinct types of BLOCKED filters in order of appearance.
 */
export function deriveGuardrailOutcome(record: RawInvocationRecord): GuardrailOutcomeResult {
  const body = record.output.outputBodyJson;
  if (body === undefined) {
    return { outcome: 'unknown', guardrailId: null, interventionFilterTypes: [] };
  }

  const assessments = collectAssessments(record);
  const filters = assessments.flatMap((a) => a.contentPolicy?.filters ?? []);
  const guardrailId =
    assessments.find((a) => a.appliedGuardrailDetails?.guardrailId !== undefined)
      ?.appliedGuardrailDetails?.guardrailId ?? null;

  const interventionFilterTypes = [
    ...new Set(filters.filter((f) => f.action === 'BLOCKED').map((f) => f.type)),
  ];

  let outcome: GuardrailOutcome;
  if (body.stopReason === 'guardrail_intervened' || interventionFilterTypes.length > 0) {
    outcome = 'blocked';
  } else if (filters.some((f) => f.detected === true && f.action === 'NONE')) {
    outcome = 'observed';
  } else if (body.trace?.guardrail !== undefined) {
    outcome = 'passed';
  } else {
    outcome = 'none';
  }

  return { outcome, guardrailId, interventionFilterTypes };
}
