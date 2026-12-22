import { z } from 'zod';

/** Path parameter of `GET /invocations/{requestId}`. */
export const GetInvocationRequestSchema = z.object({
  requestId: z.string().min(1).max(256),
});

export type GetInvocationRequest = z.infer<typeof GetInvocationRequestSchema>;
