import { z } from 'zod';

/**
 * Tolerant reader for a raw Bedrock invocation log record (Raw_Record_Reader).
 *
 * Zod objects strip unknown fields by default, so Content_Fields (prompt, completion, tool input)
 * never survive parsing. Only `requestId`, `timestamp`, `modelId`, `input`, and `output` are
 * required; everything else is optional so that Bedrock log format additions and omissions do not
 * make a record unreadable.
 */

const ToolUseBlockSchema = z.object({ name: z.string() });

/** Text blocks parse to `{}`; only the tool-use name is kept. */
const ContentBlockSchema = z.object({ toolUse: ToolUseBlockSchema.optional() });

const GuardrailFilterSchema = z.object({
  type: z.string(),
  action: z.string().optional(),
  detected: z.boolean().optional(),
});

const GuardrailAssessmentSchema = z.object({
  contentPolicy: z.object({ filters: z.array(GuardrailFilterSchema) }).optional(),
  appliedGuardrailDetails: z.object({ guardrailId: z.string().optional() }).optional(),
});

/** Assessments are keyed by the guardrail ID, which is dynamic. */
const GuardrailAssessmentsByIdSchema = z.record(z.string(), GuardrailAssessmentSchema);

const GuardrailTraceSchema = z.object({
  inputAssessment: GuardrailAssessmentsByIdSchema.optional(),
  outputAssessments: z.array(GuardrailAssessmentsByIdSchema).optional(),
});

const TokenCountSchema = z.number().int().nonnegative();

export const RawInvocationRecordSchema = z.object({
  requestId: z.string().min(1),
  timestamp: z.string().datetime(),
  modelId: z.string().min(1),
  accountId: z.string().optional(),
  region: z.string().optional(),
  inferenceRegion: z.string().optional(),
  operation: z.string().optional(),
  identity: z.object({ arn: z.string().optional() }).optional(),
  input: z.object({
    inputTokenCount: TokenCountSchema,
    cacheReadInputTokenCount: TokenCountSchema.optional(),
    cacheWriteInputTokenCount: TokenCountSchema.optional(),
    /** Presence means the input body overflowed to S3. */
    inputBodyS3Path: z.string().optional(),
    /** Presence only; the derivation never reads it. */
    inputBodyJson: z.unknown().optional(),
  }),
  output: z.object({
    outputTokenCount: TokenCountSchema,
    /** Not observed in the spike; tolerated. */
    outputBodyS3Path: z.string().optional(),
    outputBodyJson: z
      .object({
        stopReason: z.string().optional(),
        metrics: z.object({ latencyMs: z.number().nonnegative().optional() }).optional(),
        usage: z.object({ totalTokens: TokenCountSchema.optional() }).optional(),
        output: z
          .object({ message: z.object({ content: z.array(ContentBlockSchema) }) })
          .optional(),
        trace: z.object({ guardrail: GuardrailTraceSchema.optional() }).optional(),
      })
      .optional(),
  }),
});

export type RawInvocationRecord = z.infer<typeof RawInvocationRecordSchema>;
