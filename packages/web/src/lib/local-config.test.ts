import { describe, expect, it } from 'vitest';

import { assertLocalStage, sharedInfraStackName, toLocalFiles } from './local-config.js';

const outputs = {
  UserPoolId: 'us-east-1_AbC123xyz',
  SpaClientId: 'abcdef123456',
  AuthDomainUrl: 'https://hecaton-dev-ops.auth.us-east-1.amazoncognito.com',
  ApiGatewayUrl: 'https://abc123.execute-api.us-east-1.amazonaws.com/dev/',
  MachineClientSecretName: 'hecaton/secret',
};

describe('assertLocalStage', () => {
  it.each(['dev', 'itest', 'itest-a1'])('accepts %s', (s) => {
    expect(() => assertLocalStage(s)).not.toThrow();
  });
  it.each(['prod', 'staging', 'Dev', 'itest_x', ''])('refuses "%s"', (s) => {
    expect(() => assertLocalStage(s)).toThrow(`"${s}"`);
  });
});

describe('toLocalFiles', () => {
  it('maps the four outputs and nothing else', () => {
    const files = toLocalFiles(outputs, 'dev', 'us-east-1');
    expect(files.devTarget).toEqual({ apiGatewayUrl: outputs.ApiGatewayUrl });
    expect(files.config.clientId).toBe('abcdef123456');
    expect(JSON.stringify(files)).not.toContain('MachineClientSecretName');
    expect(JSON.stringify(files)).not.toContain('hecaton/secret');
  });

  it('names a missing output', () => {
    const { SpaClientId: _x, ...rest } = outputs;
    expect(() => toLocalFiles(rest, 'dev', 'us-east-1')).toThrow('SpaClientId');
  });

  it('refuses a prod stage', () => {
    expect(() => toLocalFiles(outputs, 'prod', 'us-east-1')).toThrow('"prod"');
  });

  it('refuses an API URL without the trailing slash', () => {
    expect(() =>
      toLocalFiles({ ...outputs, ApiGatewayUrl: 'https://a.example/dev' }, 'dev', 'us-east-1'),
    ).toThrow('ApiGatewayUrl');
  });
});

describe('sharedInfraStackName', () => {
  it('uses the naming generator', () => {
    expect(sharedInfraStackName('dev')).toBe('Hecaton-Dev-SharedInfra');
  });
});
