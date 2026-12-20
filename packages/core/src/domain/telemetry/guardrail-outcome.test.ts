import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { deriveGuardrailOutcome } from './guardrail-outcome.js';

const FIXTURES = new URL(
  '../../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/',
  import.meta.url,
);

function fixture(name: string) {
  return RawInvocationRecordSchema.parse(
    JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as unknown,
  );
}

function parse(output: Record<string, unknown>) {
  return RawInvocationRecordSchema.parse({
    requestId: 'req-1',
    timestamp: '2025-01-01T00:00:00Z',
    modelId: 'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/abc',
    input: { inputTokenCount: 1 },
    output: { outputTokenCount: 1, ...output },
  });
}

const assessment = (action: string, detected: boolean) => ({
  outputAssessments: [{ g: { contentPolicy: { filters: [{ type: 'HATE', action, detected }] } } }],
});

describe('deriveGuardrailOutcome', () => {
  it('guardrail-intervention fixture is blocked with PROMPT_ATTACK', () => {
    expect(deriveGuardrailOutcome(fixture('guardrail-intervention.json'))).toEqual({
      outcome: 'blocked',
      guardrailId: 'g1h2i3j4k5l6',
      interventionFilterTypes: ['PROMPT_ATTACK'],
    });
  });

  it('tool-use fixture is passed', () => {
    expect(deriveGuardrailOutcome(fixture('tool-use.json'))).toEqual({
      outcome: 'passed',
      guardrailId: 'g1h2i3j4k5l6',
      interventionFilterTypes: [],
    });
  });

  it('is unknown without an output body', () => {
    expect(deriveGuardrailOutcome(parse({})).outcome).toBe('unknown');
  });

  it('is none with a body and no guardrail trace', () => {
    expect(deriveGuardrailOutcome(parse({ outputBodyJson: { stopReason: 'end_turn' } }))).toEqual({
      outcome: 'none',
      guardrailId: null,
      interventionFilterTypes: [],
    });
  });

  it('is observed for a detected filter with action NONE', () => {
    const record = parse({ outputBodyJson: { trace: { guardrail: assessment('NONE', true) } } });
    expect(deriveGuardrailOutcome(record).outcome).toBe('observed');
  });

  it('is blocked on a BLOCKED filter even when stopReason differs', () => {
    const record = parse({
      outputBodyJson: { stopReason: 'end_turn', trace: { guardrail: assessment('BLOCKED', true) } },
    });
    expect(deriveGuardrailOutcome(record)).toMatchObject({
      outcome: 'blocked',
      interventionFilterTypes: ['HATE'],
    });
  });
});
