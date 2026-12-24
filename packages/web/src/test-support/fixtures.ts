export const validConfig = {
  stage: 'dev',
  region: 'us-east-1',
  userPoolId: 'us-east-1_AbC123xyz',
  clientId: 'abcdef123456',
  authDomainUrl: 'https://hecaton-dev-ops.auth.us-east-1.amazoncognito.com',
  apiBasePath: '/api' as const,
};

export const AGENT_ID = '0b0a2f0e-7a5e-4c43-9a4f-0d2b8a1f6e11';

export const grantFixture = {
  grantId: '0190a0b0-1111-7222-8333-444455556666',
  configName: 'alpha',
  shapeName: 's3-prefix-read',
  parameters: { bucketArn: 'arn:aws:s3:::b', prefix: 'p/' },
  grantedAt: '2026-12-24T09:00:00.000Z',
  grantedBy: 'user:abc',
};

export const fleetFixture = [
  {
    agentId: AGENT_ID,
    configName: 'alpha',
    agentType: 'agentcore-managed',
    modelIds: ['m1'],
    status: 'active',
    breakerState: 'armed',
    grants: [grantFixture],
  },
];

export const breakerFixture = {
  agentId: AGENT_ID,
  configName: 'alpha',
  breakerState: 'armed',
  status: 'active',
  alarm: null,
  alarmLookup: 'ok' as const,
  rearmable: false,
  stateMismatch: false,
};

export const invocationFixture = {
  invocationId: 'inv-1',
  requestId: 'req-1',
  occurredAt: '2026-12-24T09:30:00.000Z',
  configName: 'alpha',
  agentId: AGENT_ID,
  foundationModelId: 'model-x',
  operation: 'Converse',
  inputTokens: 10,
  outputTokens: 20,
  latencyMs: 300,
  stopReason: 'end_turn',
  guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
  toolNames: ['tool-a'],
};

export const successBody = (data: unknown): string => JSON.stringify({ success: true, data });
export const errorBody = (code: string, message: string): string =>
  JSON.stringify({ success: false, error: { code, message } });
