import { GrantRecordSchema } from '@hecaton/core';
import { z } from 'zod';

import type { ParseResult } from './parse-result.js';

/** Non-strict on purpose: a field the API adds later must not break the UI. */
export const FleetAgentSchema = z.object({
  agentId: z.string(),
  configName: z.string(),
  agentType: z.string(),
  modelIds: z.array(z.string()),
  status: z.string(),
  breakerState: z.string(),
  grants: z.array(GrantRecordSchema),
});
export type FleetAgent = z.infer<typeof FleetAgentSchema>;

export const BreakerStateSchema = z.object({
  agentId: z.string(),
  configName: z.string(),
  breakerState: z.string(),
  status: z.string(),
  alarm: z
    .object({
      name: z.string(),
      state: z.enum(['OK', 'ALARM', 'INSUFFICIENT_DATA']),
      reason: z.string(),
      updatedAt: z.string(),
    })
    .nullable(),
  alarmLookup: z.enum(['ok', 'not-found', 'failed']),
  rearmable: z.boolean(),
  stateMismatch: z.boolean(),
});
export type BreakerState = z.infer<typeof BreakerStateSchema>;

export const GrantResultSchema = z.object({
  agentId: z.string(),
  grantId: z.string(),
  configName: z.string(),
  shapeName: z.string(),
  parameters: z.record(z.string(), z.string()),
  grantedAt: z.string(),
  grantedBy: z.string(),
  expiresAt: z.string().optional(),
});
export type GrantResult = z.infer<typeof GrantResultSchema>;

export const RevokeResultSchema = z.object({
  agentId: z.string(),
  configName: z.string(),
  grantId: z.string(),
  operation: z.literal('revoked'),
});
export type RevokeResult = z.infer<typeof RevokeResultSchema>;

/** Only the fields the Invocation_View reads (Requirement 10.2) are required. */
export const InvocationSchema = z.object({
  invocationId: z.string(),
  requestId: z.string(),
  occurredAt: z.string(),
  configName: z.string(),
  agentId: z.string(),
  foundationModelId: z.string(),
  operation: z.string().nullable(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  latencyMs: z.number().nullable(),
  stopReason: z.string().nullable(),
  guardrail: z.object({ outcome: z.string() }),
  toolNames: z.array(z.string()),
});
export type Invocation = z.infer<typeof InvocationSchema>;

export const InvocationPageSchema = z.object({
  records: z.array(InvocationSchema),
  nextCursor: z.string().nullable(),
});
export type InvocationPage = z.infer<typeof InvocationPageSchema>;

function parserFor<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  return (data: unknown): ParseResult<T> => {
    const r = schema.safeParse(data);
    if (r.success) return { ok: true, data: r.data };
    const issue = r.error.issues[0];
    return { ok: false, reason: `${issue.path.join('.') || 'data'}: ${issue.message}` };
  };
}

export const parseFleet = parserFor(z.array(FleetAgentSchema));
export const parseBreakers = parserFor(z.array(BreakerStateSchema));
export const parseGrantResult = parserFor(GrantResultSchema);
export const parseRevokeResult = parserFor(RevokeResultSchema);
export const parseInvocation = parserFor(InvocationSchema);
export const parseInvocationPage = parserFor(InvocationPageSchema);
