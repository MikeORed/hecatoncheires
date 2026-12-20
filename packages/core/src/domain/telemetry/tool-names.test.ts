import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { extractToolNames } from './tool-names.js';

function parse(output: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return RawInvocationRecordSchema.parse({
    requestId: 'req-1',
    timestamp: '2025-01-01T00:00:00Z',
    modelId: 'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/abc',
    input: { inputTokenCount: 1, ...extra },
    output: { outputTokenCount: 1, ...output },
  });
}

describe('extractToolNames', () => {
  it('returns tool-use names from all output blocks in order, keeping duplicates', () => {
    const record = parse({
      outputBodyJson: {
        output: {
          message: {
            content: [
              { text: 'hi' },
              { toolUse: { name: 'b', input: {} } },
              { toolUse: { name: 'a', input: {} } },
              { toolUse: { name: 'b', input: {} } },
            ],
          },
        },
      },
    });
    expect(extractToolNames(record)).toEqual(['b', 'a', 'b']);
  });

  it('returns an empty list when there is no output body or no tool use', () => {
    expect(extractToolNames(parse({}))).toEqual([]);
    expect(
      extractToolNames(parse({ outputBodyJson: { output: { message: { content: [{}] } } } })),
    ).toEqual([]);
  });

  it('ignores toolConfig on the input body', () => {
    const record = parse(
      {},
      { inputBodyJson: { toolConfig: { tools: [{ toolSpec: { name: 'offered' } }] } } },
    );
    expect(extractToolNames(record)).toEqual([]);
  });
});
