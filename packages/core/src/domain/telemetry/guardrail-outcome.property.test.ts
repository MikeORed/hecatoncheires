import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import { deriveGuardrailOutcome } from './guardrail-outcome.js';

const NUM_RUNS = 200;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Independent oracle: walks the raw JSON record rather than the parsed schema value. */
function oracle(record: Json): 'unknown' | 'blocked' | 'observed' | 'passed' | 'none' {
  const output = record['output'];
  const body = isObject(output) ? output['outputBodyJson'] : undefined;
  if (!isObject(body)) return 'unknown';

  const trace = body['trace'];
  const guardrail = isObject(trace) ? trace['guardrail'] : undefined;

  const assessments: unknown[] = [];
  if (isObject(guardrail)) {
    const input = guardrail['inputAssessment'];
    if (isObject(input)) assessments.push(...Object.values(input));
    const outputs = guardrail['outputAssessments'];
    if (Array.isArray(outputs)) {
      for (const entry of outputs) if (isObject(entry)) assessments.push(...Object.values(entry));
    }
  }

  let blocked = body['stopReason'] === 'guardrail_intervened';
  let observed = false;
  for (const assessment of assessments) {
    const policy = isObject(assessment) ? assessment['contentPolicy'] : undefined;
    const filters = isObject(policy) ? policy['filters'] : undefined;
    if (!Array.isArray(filters)) continue;
    for (const filter of filters) {
      if (!isObject(filter)) continue;
      if (filter['action'] === 'BLOCKED') blocked = true;
      if (filter['detected'] === true && filter['action'] === 'NONE') observed = true;
    }
  }

  if (blocked) return 'blocked';
  if (observed) return 'observed';
  if (isObject(guardrail)) return 'passed';
  return 'none';
}

describe('Property 7: Guardrail outcome derivation', () => {
  /**
   * **Validates: Requirements 29.3**
   */
  it('matches the independent oracle for any raw record', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record }) => {
        const result = deriveGuardrailOutcome(RawInvocationRecordSchema.parse(record));
        expect(result.outcome).toBe(oracle(record));
        if (result.outcome !== 'blocked') {
          expect(result.interventionFilterTypes).toEqual([]);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
