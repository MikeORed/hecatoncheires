import { z } from 'zod';

export const RearmBreakerRequestSchema = z
  .object({
    agentId: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

export type RearmBreakerRequest = z.infer<typeof RearmBreakerRequestSchema>;
