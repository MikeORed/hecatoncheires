import { z } from 'zod';
import type {
  SubscriptionLogEvent,
  SubscriptionPayload,
} from '../../../ports/subscription-payload.js';

/**
 * CloudWatch Logs subscription payload, as delivered to a Lambda after
 * base64 + gzip decoding of `awslogs.data`. Unknown keys are stripped.
 */
export const SubscriptionLogEventSchema: z.ZodType<SubscriptionLogEvent> = z.object({
  id: z.string(),
  timestamp: z.number().int().nonnegative(),
  message: z.string(),
});

export const SubscriptionPayloadSchema: z.ZodType<SubscriptionPayload> = z.object({
  messageType: z.enum(['DATA_MESSAGE', 'CONTROL_MESSAGE']),
  owner: z.string(),
  logGroup: z.string(),
  logStream: z.string(),
  subscriptionFilters: z.array(z.string()),
  logEvents: z.array(SubscriptionLogEventSchema),
});
