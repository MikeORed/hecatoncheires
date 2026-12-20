import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { arbRawInvocationRecord } from '../test-generators/raw-invocation-record.arb.js';
import { RawInvocationRecordSchema } from './raw-invocation-record.schema.js';

const FIXTURE_DIR = fileURLToPath(
  new URL('../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/', import.meta.url),
);

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(`${FIXTURE_DIR}${name}`, 'utf8'));
}

const RECORD_FIXTURES = [
  'plain-invocation.json',
  'tool-use.json',
  'guardrail-intervention.json',
  'overflow-pointer.json',
] as const;

describe('RawInvocationRecordSchema', () => {
  it.each(RECORD_FIXTURES)('parses the spike fixture %s', (name) => {
    expect(RawInvocationRecordSchema.safeParse(readFixture(name)).success).toBe(true);
  });

  it('parses the record inside the subscription envelope fixture', () => {
    const envelope = readFixture('subscription-envelope.json') as {
      decoded: { logEvents: { message: string }[] };
    };
    const [first] = envelope.decoded.logEvents;
    expect(first).toBeDefined();
    const parsed = RawInvocationRecordSchema.safeParse(JSON.parse(first?.message ?? ''));
    expect(parsed.success).toBe(true);
  });

  it('reads tool names from the tool-use fixture output and strips tool input', () => {
    const parsed = RawInvocationRecordSchema.parse(readFixture('tool-use.json'));
    const content = parsed.output.outputBodyJson?.output?.message.content ?? [];
    const names = content.flatMap((block) => (block.toolUse ? [block.toolUse.name] : []));
    expect(names.length).toBeGreaterThan(0);
    for (const block of content) {
      if (block.toolUse) expect(Object.keys(block.toolUse)).toEqual(['name']);
    }
  });

  it('keys the guardrail trace by the dynamic guardrail ID', () => {
    const parsed = RawInvocationRecordSchema.parse(readFixture('guardrail-intervention.json'));
    const assessments = parsed.output.outputBodyJson?.trace?.guardrail?.inputAssessment;
    expect(Object.keys(assessments ?? {})).toEqual(['g1h2i3j4k5l6']);
    expect(assessments?.['g1h2i3j4k5l6']?.contentPolicy?.filters[0]?.type).toBe('PROMPT_ATTACK');
  });

  it('flags the overflow fixture by the input S3 path', () => {
    const parsed = RawInvocationRecordSchema.parse(readFixture('overflow-pointer.json'));
    expect(parsed.input.inputBodyS3Path).toBeDefined();
    expect(parsed.input.inputBodyJson).toBeUndefined();
  });

  it('accepts a record with only the five required fields', () => {
    const minimal = {
      requestId: 'r-1',
      timestamp: '2026-12-19T21:39:56Z',
      modelId: 'm-1',
      input: { inputTokenCount: 1 },
      output: { outputTokenCount: 2 },
    };
    expect(RawInvocationRecordSchema.safeParse(minimal).success).toBe(true);
  });

  it.each(['requestId', 'timestamp', 'modelId', 'input', 'output'] as const)(
    'rejects a record without %s',
    (field) => {
      const record: Record<string, unknown> = {
        requestId: 'r-1',
        timestamp: '2026-12-19T21:39:56Z',
        modelId: 'm-1',
        input: { inputTokenCount: 1 },
        output: { outputTokenCount: 2 },
      };
      delete record[field];
      expect(RawInvocationRecordSchema.safeParse(record).success).toBe(false);
    },
  );

  it('strips unknown fields at every level', () => {
    const parsed = RawInvocationRecordSchema.parse({
      requestId: 'r-1',
      timestamp: '2026-12-19T21:39:56Z',
      modelId: 'm-1',
      futureField: 'x',
      input: { inputTokenCount: 1, futureInput: 'x' },
      output: { outputTokenCount: 2, futureOutput: 'x' },
    });
    expect(parsed).not.toHaveProperty('futureField');
    expect(parsed.input).not.toHaveProperty('futureInput');
    expect(parsed.output).not.toHaveProperty('futureOutput');
  });

  it('parses every generated record, strips content, and keeps output tool names in order', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record, sentinels, outputToolNames }) => {
        const parsed = RawInvocationRecordSchema.parse(record);
        const body = parsed.output.outputBodyJson;
        const names = (body?.output?.message.content ?? []).flatMap((block) =>
          block.toolUse ? [block.toolUse.name] : [],
        );
        expect(names).toEqual(outputToolNames);
        const serializedBody = JSON.stringify(body ?? {});
        for (const sentinel of sentinels) expect(serializedBody).not.toContain(sentinel);
        expect(new Set(sentinels).size).toBe(sentinels.length);
      }),
      { numRuns: 100 },
    );
  });
});
