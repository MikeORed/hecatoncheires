import { z } from 'zod';
import { TELEMETRY_LIMITS } from '@hecaton/core';

/**
 * Query-string parameters of `GET /invocations`. Range caps (window days, maximum limit) are
 * enforced by `validateWindowQuery` in core, not here.
 */
export const QueryInvocationsRequestSchema = z.object({
  configName: z.string().min(1),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  limit: z.coerce.number().int().default(TELEMETRY_LIMITS.invocationQueryDefaultLimit),
  cursor: z.string().min(1).optional(),
});

export type QueryInvocationsRequest = z.infer<typeof QueryInvocationsRequestSchema>;
