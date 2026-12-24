import * as cdk from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { API_SCOPES, NamingGenerator, RESOURCE_SERVER_ID } from '@hecaton/core';
import { OPERATOR_ACCESS_TOKEN_VALIDITY, OPERATOR_REFRESH_TOKEN_VALIDITY } from '../config/auth.js';

export interface OperatorAuthProps {
  readonly stage: string;
  /**
   * Admin_User address. The user is created only when this is set and the stage is not `itest*`.
   * `resolveAdminEmail` validates it before it gets here.
   */
  readonly adminEmail?: string;
}

/** Local sign-in and sign-out URL of the operator web UI (3.1-2b). Not allowed on prod. */
const LOCAL_UI_URL = 'http://localhost:5173/';

/**
 * Operator authentication: the Cognito User_Pool, its Resource_Server and hosted domain, the
 * SPA_Client (authorization code with PKCE) and the Machine_Client (client credentials), and the
 * Client_Secret_Store that holds the Machine_Client secret.
 */
export class OperatorAuth extends Construct {
  readonly userPool: cognito.UserPool;
  readonly spaClient: cognito.UserPoolClient;
  readonly machineClient: cognito.UserPoolClient;
  readonly machineClientSecret: secretsmanager.Secret;
  readonly domain: cognito.UserPoolDomain;

  constructor(scope: Construct, id: string, props: OperatorAuthProps) {
    super(scope, id);

    const { stage, adminEmail } = props;
    const naming = new NamingGenerator(stage);
    const isItest = stage.startsWith('itest');
    const removalPolicy = isItest ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN;

    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: naming.userPoolName(),
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      mfa: cognito.Mfa.OFF,
      removalPolicy,
    });

    const scopes = [
      new cognito.ResourceServerScope({
        scopeName: 'read',
        scopeDescription: 'Read fleet, breaker and invocation state',
      }),
      new cognito.ResourceServerScope({
        scopeName: 'grant',
        scopeDescription: 'Grant and revoke capability shapes',
      }),
      new cognito.ResourceServerScope({
        scopeName: 'rearm',
        scopeDescription: 'Re-arm a tripped breaker',
      }),
    ];
    const resourceServer = this.userPool.addResourceServer('ResourceServer', {
      identifier: RESOURCE_SERVER_ID,
      userPoolResourceServerName: RESOURCE_SERVER_ID,
      scopes,
    });
    const apiScopes = Object.values(API_SCOPES).map((scopeName) =>
      cognito.OAuthScope.custom(scopeName),
    );

    this.domain = this.userPool.addDomain('Domain', {
      cognitoDomain: { domainPrefix: naming.authDomainPrefix() },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });

    const tokenValidity = OPERATOR_ACCESS_TOKEN_VALIDITY;
    const localUrls = stage === 'prod' ? undefined : [LOCAL_UI_URL];

    this.spaClient = this.userPool.addClient('SpaClient', {
      userPoolClientName: naming.spaClientName(),
      generateSecret: false,
      authFlows: {},
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, ...apiScopes],
        callbackUrls: localUrls,
        logoutUrls: localUrls,
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: tokenValidity,
      idTokenValidity: tokenValidity,
      refreshTokenValidity: OPERATOR_REFRESH_TOKEN_VALIDITY,
    });
    this.spaClient.node.addDependency(resourceServer);

    // The newer managed login pages render only when the client has a branding resource.
    new cognito.CfnManagedLoginBranding(this, 'SpaBranding', {
      userPoolId: this.userPool.userPoolId,
      clientId: this.spaClient.userPoolClientId,
      useCognitoProvidedValues: true,
    }).node.addDependency(this.domain);

    this.machineClient = this.userPool.addClient('MachineClient', {
      userPoolClientName: naming.machineClientName(),
      generateSecret: true,
      authFlows: {},
      oAuth: {
        flows: { clientCredentials: true },
        scopes: apiScopes,
      },
      accessTokenValidity: tokenValidity,
    });
    this.machineClient.node.addDependency(resourceServer);

    // userPoolClientSecret is a deploy-time attribute, so the template holds a Fn::GetAtt and
    // never the secret value.
    this.machineClientSecret = new secretsmanager.Secret(this, 'MachineClientSecret', {
      secretName: naming.machineClientSecretName(),
      secretStringValue: this.machineClient.userPoolClientSecret,
      removalPolicy,
    });

    if (!isItest && adminEmail !== undefined) {
      new cognito.CfnUserPoolUser(this, 'AdminUser', {
        userPoolId: this.userPool.userPoolId,
        username: adminEmail,
        desiredDeliveryMediums: ['EMAIL'],
        userAttributes: [
          { name: 'email', value: adminEmail },
          { name: 'email_verified', value: 'true' },
        ],
      });
    }
  }
}
