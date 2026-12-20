/** One log event of a CloudWatch Logs subscription delivery. */
export interface SubscriptionLogEvent {
  readonly id: string;
  /** Producer timestamp, epoch milliseconds. */
  readonly timestamp: number;
  readonly message: string;
}

/**
 * A decoded CloudWatch Logs subscription delivery, as the enrichment use-case consumes it. The
 * subscription DTO mapper produces this shape from the wire format.
 */
export interface SubscriptionPayload {
  readonly messageType: 'DATA_MESSAGE' | 'CONTROL_MESSAGE';
  readonly owner: string;
  readonly logGroup: string;
  readonly logStream: string;
  readonly subscriptionFilters: readonly string[];
  readonly logEvents: readonly SubscriptionLogEvent[];
}
