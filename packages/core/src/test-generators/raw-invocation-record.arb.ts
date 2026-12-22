import fc from 'fast-check';

/** JSON object as it comes out of `JSON.parse` of a log event message. */
export type RawRecordJson = Record<string, unknown>;

/**
 * A generated raw record with what a test needs to assert on it.
 * - `record` parses with `RawInvocationRecordSchema`.
 * - `sentinels` are unique strings placed in every Content_Field of the record (prompt, system
 *   text, tool-config tool names, completion text, tool input values, overflow S3 paths). None of
 *   them may appear in any output derived from the record.
 * - `outputToolNames` are the names of the output tool-use blocks, in order. They are not content.
 */
export interface RawRecordSample {
  readonly record: RawRecordJson;
  readonly sentinels: readonly string[];
  readonly outputToolNames: readonly string[];
}

const arbRegion = fc.constantFrom('us-east-1', 'us-west-2', 'eu-central-1', 'ap-northeast-1');
const arbOperation = fc.constantFrom('Converse', 'ConverseStream', 'InvokeModel');
const arbResourceId = fc.stringMatching(/^[a-z0-9]{12}$/);
const arbTokens = fc.integer({ min: 0, max: 2_000_000 });
const arbToolName = fc.stringMatching(/^[a-z][a-z0-9_-]{0,31}$/);
const arbFilterType = fc.constantFrom('HATE', 'INSULTS', 'SEXUAL', 'VIOLENCE', 'PROMPT_ATTACK');

/** Second-precision UTC timestamp, as Bedrock writes it. */
const arbTimestamp = fc
  .date({ min: new Date('2024-01-01T00:00:00Z'), max: new Date('2030-12-31T23:59:59Z') })
  .map((date) => `${date.toISOString().slice(0, 19)}Z`);

/** Builds the sentinel arbitrary of one call site, named by label. */
export type SentinelFactory = (label: string) => fc.Arbitrary<string>;

/** A fresh unique sentinel per call site; the UUID makes collisions between sites negligible. */
const uuidSentinel: SentinelFactory = (label) => fc.uuid().map((id) => `sentinel-${label}-${id}`);

/**
 * A unique sentinel followed by free text that may hold spaces, #, quotes, and non-ASCII
 * characters, as real prompts do. The UUID keeps it unique and unlike any generated metadata.
 */
const freeTextSentinel: SentinelFactory = (label) =>
  fc
    .tuple(fc.uuid(), fc.string({ maxLength: 24 }))
    .map(([id, text]) => `sentinel-${label}-${id} ${text} #`);

interface GuardrailPart {
  readonly trace: RawRecordJson | undefined;
}

/** Assessments keyed by a dynamic guardrail ID, for input and/or output. */
const arbGuardrailTrace: fc.Arbitrary<GuardrailPart> = fc
  .record({
    present: fc.boolean(),
    guardrailId: arbResourceId,
    hasInput: fc.boolean(),
    outputCount: fc.integer({ min: 0, max: 2 }),
    filters: fc.array(
      fc.record({
        type: arbFilterType,
        action: fc.constantFrom('BLOCKED', 'NONE'),
        detected: fc.boolean(),
      }),
      { maxLength: 3 },
    ),
    withDetails: fc.boolean(),
  })
  .map(({ present, guardrailId, hasInput, outputCount, filters, withDetails }) => {
    if (!present) return { trace: undefined };
    const assessment = (): RawRecordJson => ({
      ...(filters.length > 0 ? { contentPolicy: { filters } } : {}),
      ...(withDetails ? { appliedGuardrailDetails: { guardrailId } } : {}),
    });
    const guardrail: RawRecordJson = {
      ...(hasInput ? { inputAssessment: { [guardrailId]: assessment() } } : {}),
      ...(outputCount > 0
        ? {
            outputAssessments: Array.from({ length: outputCount }, () => ({
              [guardrailId]: assessment(),
            })),
          }
        : {}),
    };
    return { trace: { guardrail } };
  });

/**
 * Arbitrary for a valid raw Bedrock invocation log record, with content sentinels.
 *
 * - Required fields are always present; every optional field is present or absent at random.
 * - The input body is inline (`inputBodyJson`: prompt, system text, and tool-config tool names, all
 *   sentinels) or overflowed (`inputBodyS3Path` sentinel, with or without `inputBodyJson`). The
 *   output body is inline, absent, or overflowed (`outputBodyS3Path` sentinel, no body).
 * - Output content blocks are text blocks (sentinel) and optional tool-use blocks (generated name,
 *   sentinel input value), in random order.
 * - Optionally carries guardrail assessments keyed by a dynamic guardrail ID.
 */
function buildArbRawInvocationRecord(arbSentinel: SentinelFactory): fc.Arbitrary<RawRecordSample> {
  return fc
    .record({
      requestId: fc.uuid(),
      timestamp: arbTimestamp,
      modelId: arbResourceId.map(
        (id) => `arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/${id}`,
      ),
      accountId: fc.option(fc.stringMatching(/^[0-9]{12}$/), { nil: undefined }),
      region: fc.option(arbRegion, { nil: undefined }),
      inferenceRegion: fc.option(arbRegion, { nil: undefined }),
      operation: fc.option(arbOperation, { nil: undefined }),
      identityArn: fc.option(arbResourceId, { nil: undefined }),
      inputTokenCount: arbTokens,
      cacheRead: fc.option(arbTokens, { nil: undefined }),
      cacheWrite: fc.option(arbTokens, { nil: undefined }),
      outputTokenCount: arbTokens,
      inputMode: fc.constantFrom('inline', 'overflow', 'overflow-with-body'),
      outputMode: fc.constantFrom('inline', 'inline', 'absent', 'overflow'),
      promptSentinel: arbSentinel('prompt'),
      systemSentinel: arbSentinel('system'),
      configToolSentinels: fc.array(arbSentinel('config-tool'), { maxLength: 3 }),
      inputPathSentinel: arbSentinel('input-s3'),
      outputPathSentinel: arbSentinel('output-s3'),
      blocks: fc.array(
        fc.oneof(
          fc.record({ kind: fc.constant('text' as const), sentinel: arbSentinel('completion') }),
          fc.record({
            kind: fc.constant('tool' as const),
            name: arbToolName,
            sentinel: arbSentinel('tool-input'),
          }),
        ),
        { maxLength: 6 },
      ),
      stopReason: fc.option(
        fc.constantFrom('end_turn', 'tool_use', 'max_tokens', 'guardrail_intervened'),
        { nil: undefined },
      ),
      latencyMs: fc.option(fc.integer({ min: 0, max: 600_000 }), { nil: undefined }),
      totalTokens: fc.option(arbTokens, { nil: undefined }),
      guardrail: arbGuardrailTrace,
    })
    .map((f): RawRecordSample => {
      const sentinels: string[] = [];
      const keep = (value: string): string => {
        sentinels.push(value);
        return value;
      };

      const input: RawRecordJson = {
        inputContentType: 'application/json',
        inputTokenCount: f.inputTokenCount,
        ...(f.cacheRead !== undefined ? { cacheReadInputTokenCount: f.cacheRead } : {}),
        ...(f.cacheWrite !== undefined ? { cacheWriteInputTokenCount: f.cacheWrite } : {}),
      };
      if (f.inputMode !== 'overflow') {
        input['inputBodyJson'] = {
          messages: [{ role: 'user', content: [{ text: keep(f.promptSentinel) }] }],
          system: [{ text: keep(f.systemSentinel) }],
          ...(f.configToolSentinels.length > 0
            ? {
                toolConfig: {
                  tools: f.configToolSentinels.map((name) => ({ toolSpec: { name: keep(name) } })),
                },
              }
            : {}),
        };
      }
      if (f.inputMode !== 'inline') {
        input['inputBodyS3Path'] = keep(`s3://bucket/${f.inputPathSentinel}`);
      }

      const outputToolNames: string[] = [];
      const output: RawRecordJson = {
        outputContentType: 'application/json',
        outputTokenCount: f.outputTokenCount,
      };
      if (f.outputMode === 'overflow') {
        output['outputBodyS3Path'] = keep(`s3://bucket/${f.outputPathSentinel}`);
      } else if (f.outputMode === 'inline') {
        const content = f.blocks.map((block) => {
          if (block.kind === 'text') return { text: keep(block.sentinel) };
          outputToolNames.push(block.name);
          return {
            toolUse: {
              toolUseId: 'tooluse_synthetic',
              name: block.name,
              input: { command: keep(block.sentinel) },
            },
          };
        });
        output['outputBodyJson'] = {
          output: { message: { role: 'assistant', content } },
          ...(f.stopReason !== undefined ? { stopReason: f.stopReason } : {}),
          ...(f.latencyMs !== undefined ? { metrics: { latencyMs: f.latencyMs } } : {}),
          ...(f.totalTokens !== undefined ? { usage: { totalTokens: f.totalTokens } } : {}),
          ...(f.guardrail.trace !== undefined ? { trace: f.guardrail.trace } : {}),
        };
      }

      const record: RawRecordJson = {
        requestId: f.requestId,
        timestamp: f.timestamp,
        modelId: f.modelId,
        ...(f.accountId !== undefined ? { accountId: f.accountId } : {}),
        ...(f.region !== undefined ? { region: f.region } : {}),
        ...(f.inferenceRegion !== undefined ? { inferenceRegion: f.inferenceRegion } : {}),
        ...(f.operation !== undefined ? { operation: f.operation } : {}),
        ...(f.identityArn !== undefined
          ? { identity: { arn: `arn:aws:iam::111111111111:role/${f.identityArn}` } }
          : {}),
        input,
        output,
      };

      return { record, sentinels, outputToolNames };
    });
}

/** Raw record whose content sentinels are UUID-based tokens. */
export const arbRawInvocationRecord: fc.Arbitrary<RawRecordSample> =
  buildArbRawInvocationRecord(uuidSentinel);

/**
 * Raw record whose prompt, system, completion, tool-input and overflow-path positions hold
 * sentinels followed by free text (spaces, #, quotes, non-ASCII). Each sentinel starts with
 * sentinel-{label}-{uuid}, so a test can search for it.
 */
export const arbRawInvocationRecordWithFreeText: fc.Arbitrary<RawRecordSample> =
  buildArbRawInvocationRecord(freeTextSentinel);
