import { describe, expect, it } from 'vitest';
import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { API_SCOPES, NamingGenerator } from '@hecaton/core';
import { OperatorAuth } from '../../lib/constructs/operator-auth.construct.js';

const ADMIN = 'admin@example.com';

function synth(stage: string, adminEmail?: string): Template {
  const stack = new Stack(undefined, 'AuthStack');
  new OperatorAuth(stack, 'OperatorAuth', { stage, adminEmail });
  return Template.fromStack(stack);
}

const SCOPES = Object.values(API_SCOPES).sort();

function clientsByName(template: Template, name: string): Record<string, unknown> {
  const found = Object.values(template.findResources('AWS::Cognito::UserPoolClient')).filter(
    (r) => r.Properties.ClientName === name,
  );
  expect(found).toHaveLength(1);
  return found[0].Properties as Record<string, unknown>;
}

describe.each([
  ['dev', 'Retain'],
  ['prod', 'Retain'],
  ['itest', 'Delete'],
])('OperatorAuth on %s', (stage, removal) => {
  const naming = new NamingGenerator(stage);
  const template = synth(stage, ADMIN);

  it('creates the user pool with sign-up off, email sign-in, recovery and no MFA', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      UserPoolName: naming.userPoolName(),
      UsernameAttributes: ['email'],
      AutoVerifiedAttributes: ['email'],
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      MfaConfiguration: 'OFF',
      AccountRecoverySetting: {
        RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }],
      },
    });
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: removal,
      UpdateReplacePolicy: removal,
    });
  });

  it('creates the resource server with the three scopes', () => {
    template.hasResourceProperties('AWS::Cognito::UserPoolResourceServer', {
      Identifier: 'hecaton',
      Scopes: Match.arrayWith([
        Match.objectLike({ ScopeName: 'read' }),
        Match.objectLike({ ScopeName: 'grant' }),
        Match.objectLike({ ScopeName: 'rearm' }),
      ]),
    });
    const servers = Object.values(template.findResources('AWS::Cognito::UserPoolResourceServer'));
    expect(servers).toHaveLength(1);
    expect(servers[0].Properties.Scopes).toHaveLength(3);
  });

  it('creates the domain with the newer managed login and the SPA branding', () => {
    template.hasResourceProperties('AWS::Cognito::UserPoolDomain', {
      Domain: naming.authDomainPrefix(),
      ManagedLoginVersion: 2,
    });
    template.hasResourceProperties('AWS::Cognito::ManagedLoginBranding', {
      UseCognitoProvidedValues: true,
    });
  });

  it('creates exactly two clients and no password auth flow', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 2);
    for (const client of Object.values(template.findResources('AWS::Cognito::UserPoolClient'))) {
      expect(client.Properties.ExplicitAuthFlows ?? []).toEqual(
        expect.not.arrayContaining(['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_ADMIN_USER_PASSWORD_AUTH']),
      );
    }
  });

  it('configures the SPA client for authorization code with callbacks per stage', () => {
    const spa = clientsByName(template, naming.spaClientName());
    expect(spa.GenerateSecret).toBeFalsy();
    expect(spa.AllowedOAuthFlows).toEqual(['code']);
    expect([...(spa.AllowedOAuthScopes as string[])].sort()).toEqual(
      ['email', 'openid', ...SCOPES].sort(),
    );
    expect(spa.PreventUserExistenceErrors).toBe('ENABLED');
    expect(spa.AccessTokenValidity).toBe(60);
    expect(spa.IdTokenValidity).toBe(60);
    expect(spa.RefreshTokenValidity).toBe(720);
    if (stage === 'prod') {
      expect(JSON.stringify(spa.CallbackURLs ?? [])).not.toContain('localhost');
      expect(JSON.stringify(spa.LogoutURLs ?? [])).not.toContain('localhost');
    } else {
      expect(spa.CallbackURLs).toEqual(['http://localhost:5173/']);
      expect(spa.LogoutURLs).toEqual(['http://localhost:5173/']);
    }
  });

  it('configures the machine client for client credentials with the three scopes', () => {
    const machine = clientsByName(template, naming.machineClientName());
    expect(machine.GenerateSecret).toBe(true);
    expect(machine.AllowedOAuthFlows).toEqual(['client_credentials']);
    expect([...(machine.AllowedOAuthScopes as string[])].sort()).toEqual(SCOPES);
    expect(machine.AccessTokenValidity).toBe(60);
  });

  it('stores the machine client secret by Fn::GetAtt, never as a literal', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: naming.machineClientSecretName(),
      SecretString: { 'Fn::GetAtt': Match.anyValue() },
    });
    template.hasResource('AWS::SecretsManager::Secret', {
      DeletionPolicy: removal,
    });
  });
});

describe('OperatorAuth Admin_User', () => {
  it.each(['dev', 'prod'])('creates one admin user on %s without a password or group', (stage) => {
    const template = synth(stage, ADMIN);
    template.resourceCountIs('AWS::Cognito::UserPoolUser', 1);
    template.hasResourceProperties('AWS::Cognito::UserPoolUser', {
      Username: ADMIN,
      DesiredDeliveryMediums: ['EMAIL'],
      UserAttributes: [
        { Name: 'email', Value: ADMIN },
        { Name: 'email_verified', Value: 'true' },
      ],
    });
    const user = Object.values(template.findResources('AWS::Cognito::UserPoolUser'))[0];
    expect(user.Properties.TemporaryPassword).toBeUndefined();
    expect(JSON.stringify(template.toJSON())).not.toMatch(/temporarypassword/i);
    template.resourceCountIs('AWS::Cognito::UserPoolGroup', 0);
    template.resourceCountIs('AWS::Cognito::UserPoolUserToGroupAttachment', 0);
  });

  it('creates no admin user on itest, with or without a value', () => {
    synth('itest', ADMIN).resourceCountIs('AWS::Cognito::UserPoolUser', 0);
    synth('itest').resourceCountIs('AWS::Cognito::UserPoolUser', 0);
  });
});
