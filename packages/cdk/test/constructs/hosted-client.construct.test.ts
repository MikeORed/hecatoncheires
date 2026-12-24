import { describe, expect, it } from 'vitest';
import { Duration, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import { NamingGenerator } from '@hecaton/core';
import { HostedClient } from '../../lib/constructs/hosted-client.construct.js';

const URL = 'https://d111111abcdef8.cloudfront.net/';

function synth(stage: string): Template {
  const stack = new Stack(undefined, 'WebStack');
  const userPool = cognito.UserPool.fromUserPoolId(stack, 'Pool', 'us-east-1_abc123');
  new HostedClient(stack, 'HostedClient', { stage, userPool, distributionUrl: URL });
  return Template.fromStack(stack);
}

describe.each(['dev', 'itest-a'])('HostedClient on %s', (stage) => {
  const template = synth(stage);

  it('creates one public authorization-code client named by the Naming_Generator', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      ClientName: new NamingGenerator(stage).webClientName(),
      GenerateSecret: false,
      AllowedOAuthFlows: ['code'],
      AllowedOAuthFlowsUserPoolClient: true,
      CallbackURLs: [URL],
      LogoutURLs: [URL],
      PreventUserExistenceErrors: 'ENABLED',
      SupportedIdentityProviders: ['COGNITO'],
    });
  });

  it('allows exactly openid, hecaton/read and hecaton/grant', () => {
    const [client] = Object.values(template.findResources('AWS::Cognito::UserPoolClient'));
    expect([...client.Properties.AllowedOAuthScopes].sort()).toEqual([
      'hecaton/grant',
      'hecaton/read',
      'openid',
    ]);
    expect(client.Properties.AllowedOAuthScopes).toHaveLength(3);
  });

  it('uses the shared token validity', () => {
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      AccessTokenValidity: Duration.minutes(60).toMinutes(),
      IdTokenValidity: Duration.minutes(60).toMinutes(),
      RefreshTokenValidity: Duration.hours(12).toMinutes(),
      TokenValidityUnits: { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'minutes' },
    });
  });

  it('adds managed login branding with the Cognito-provided values', () => {
    template.resourceCountIs('AWS::Cognito::ManagedLoginBranding', 1);
    template.hasResourceProperties('AWS::Cognito::ManagedLoginBranding', {
      UserPoolId: 'us-east-1_abc123',
      UseCognitoProvidedValues: true,
    });
  });
});
