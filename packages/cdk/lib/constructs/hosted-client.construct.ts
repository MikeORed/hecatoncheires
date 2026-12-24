import * as cognito from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';
import { API_SCOPES, NamingGenerator } from '@hecaton/core';
import { OPERATOR_ACCESS_TOKEN_VALIDITY, OPERATOR_REFRESH_TOKEN_VALIDITY } from '../config/auth.js';

export interface HostedClientProps {
  readonly stage: string;
  readonly userPool: cognito.IUserPool;
  /** The Distribution_Url with a trailing slash. It is the only callback and sign-out URL. */
  readonly distributionUrl: string;
}

/** Scopes the hosted UI requests (D86): `openid`, `hecaton/read` and `hecaton/grant`. */
const HOSTED_API_SCOPES = [API_SCOPES.read, API_SCOPES.grant];

/**
 * The Hosted_Client: a public user pool client for the hosted SPA (authorization code with PKCE),
 * with the Distribution_Url as its only callback, and the managed login branding it needs (D67).
 */
export class HostedClient extends Construct {
  readonly client: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: HostedClientProps) {
    super(scope, id);

    const naming = new NamingGenerator(props.stage);
    const tokenValidity = OPERATOR_ACCESS_TOKEN_VALIDITY;

    this.client = new cognito.UserPoolClient(this, 'Client', {
      userPool: props.userPool,
      userPoolClientName: naming.webClientName(),
      generateSecret: false,
      authFlows: {},
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [
          cognito.OAuthScope.OPENID,
          ...HOSTED_API_SCOPES.map((name) => cognito.OAuthScope.custom(name)),
        ],
        callbackUrls: [props.distributionUrl],
        logoutUrls: [props.distributionUrl],
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: tokenValidity,
      idTokenValidity: tokenValidity,
      refreshTokenValidity: OPERATOR_REFRESH_TOKEN_VALIDITY,
    });

    // The newer managed login pages render only when the client has a branding resource.
    new cognito.CfnManagedLoginBranding(this, 'Branding', {
      userPoolId: props.userPool.userPoolId,
      clientId: this.client.userPoolClientId,
      useCognitoProvidedValues: true,
    });
  }
}
