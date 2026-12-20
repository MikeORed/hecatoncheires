import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readEnrichedInvocation } from '../../schemas/enriched-invocation.schema.js';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { arbEnrichedInvocation } from '../../test-generators/enriched-invocation.arb.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import { deriveEnrichedInvocation, type ProfileResolution } from './derive-enriched-invocation.js';

/**
 * Feature: phase-2-telemetry-pipeline, Property 10: Unknown fields do not change the result
 *
 * **Validates: Requirements 29.4, 29.8, 32.4, 32.6**
 */
const NUM_RUNS = 200;

type Json = Record<string, unknown>;

const resolution: ProfileResolution = {
  agentId: 'agent-0001',
  configName: 'test-managed',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profile: {
    profileEntityId: 'a1b2c3d4e5f6',
    label: 'primary',
    modelId: 'us.anthropic.claude-sonnet-4',
  },
};
const ctx = { stage: 'dev' };

/** Extra fields use a prefix that no known field has, so they never collide with a real key. */
const arbExtras = fc.dictionary(
  fc.stringMatching(/^[a-z]{1,8}$/).map((key) => `x_unknown_${key}`),
  fc.jsonValue(),
  { minKeys: 1, maxKeys: 3 },
);

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Adds extras to the fixed-key objects of a raw record. Objects keyed by dynamic guardrail IDs
 * are left alone, because an extra key there is a guardrail, not an unknown field.
 */
function injectRaw(record: Json, extras: Json): Json {
  const withExtras = (value: unknown): unknown =>
    isObject(value) ? { ...value, ...extras } : value;
  const output = isObject(record['output']) ? record['output'] : {};
  const body = isObject(output['outputBodyJson']) ? output['outputBodyJson'] : undefined;

  let newBody: unknown = body;
  if (body !== undefined) {
    const message = isObject(body['output']) ? body['output']['message'] : undefined;
    const content =
      isObject(message) && Array.isArray(message['content']) ? message['content'] : [];
    const newContent = content.map((block: unknown) => {
      if (!isObject(block)) return block;
      const toolUse = withExtras(block['toolUse']);
      return {
        ...block,
        ...extras,
        ...(toolUse !== undefined ? { toolUse } : {}),
      };
    });
    newBody = {
      ...body,
      ...extras,
      ...(isObject(message)
        ? {
            output: {
              ...(body['output'] as Json),
              ...extras,
              message: { ...message, ...extras, content: newContent },
            },
          }
        : {}),
      ...(isObject(body['metrics']) ? { metrics: withExtras(body['metrics']) } : {}),
      ...(isObject(body['usage']) ? { usage: withExtras(body['usage']) } : {}),
    };
  }

  return {
    ...record,
    ...extras,
    ...(isObject(record['identity']) ? { identity: withExtras(record['identity']) } : {}),
    input: withExtras(record['input']),
    output: { ...output, ...extras, ...(newBody !== undefined ? { outputBodyJson: newBody } : {}) },
  };
}

describe('Property 10: Unknown fields do not change the result', () => {
  it('raw record: injected unknown fields leave the parsed record and derivation unchanged', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, arbExtras, ({ record }, extras) => {
        const base = RawInvocationRecordSchema.parse(record);
        const injected = RawInvocationRecordSchema.parse(injectRaw(record, extras));
        expect(injected).toEqual(base);
        expect(deriveEnrichedInvocation(injected, resolution, ctx)).toEqual(
          deriveEnrichedInvocation(base, resolution, ctx),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('canonical record: extra top-level and guardrail fields read as ok with an equal value', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, arbExtras, (invocation, extras) => {
        const base = readEnrichedInvocation(invocation);
        expect(base.status).toBe('ok');
        const injected = readEnrichedInvocation({
          ...invocation,
          ...extras,
          guardrail: { ...invocation.guardrail, ...extras },
        });
        expect(injected).toEqual(base);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
