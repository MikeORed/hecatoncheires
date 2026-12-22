/** Enriched_Invocation (canonical version 1) as returned by the read API. Fields are explicit. */
export interface InvocationResponse {
  canonicalVersion: 1;
  invocationId: string;
  requestId: string;
  occurredAt: string;
  accountId: string | null;
  region: string | null;
  inferenceRegion: string | null;
  operation: string | null;
  stage: string;
  configName: string;
  agentId: string;
  roleName: string;
  profileEntityId: string;
  profileLabel: string;
  foundationModelId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
  latencyMs: number | null;
  stopReason: string | null;
  guardrail: {
    outcome: 'none' | 'passed' | 'blocked' | 'observed' | 'unknown';
    guardrailId: string | null;
    interventionFilterTypes: string[];
  };
  toolNames: string[];
  toolNamesTruncated: boolean;
  toolUseCount: number;
  /** Present only on records written after sensitive-tool detection shipped. */
  notifyToolCount?: number;
  tripToolCount?: number;
  bodyOverflowed: boolean;
}

export interface InvocationPageResponse {
  records: InvocationResponse[];
  /** Null when there are no further records. */
  nextCursor: string | null;
}
