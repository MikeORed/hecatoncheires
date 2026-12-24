import * as cdk from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';
import { NamingGenerator } from '@hecaton/core';
import { HostedClient } from '../constructs/hosted-client.construct.js';
import { HostedSite } from '../constructs/hosted-site.construct.js';

export interface WebStackProps extends cdk.StackProps {
  readonly stage: string;
  /** The Site_Build directory. Tests pass a fixture directory. */
  readonly siteAssetDir: string;
  readonly userPool: cognito.IUserPool;
  readonly authDomainUrl: string;
  readonly restApi: apigateway.IRestApi;
}

/**
 * The opt-in Web stack (D85): the hosted operator SPA, its CloudFront distribution and its
 * Hosted_Client. It reads the user pool, the login domain and the REST API from SharedInfra.
 */
export class WebStack extends cdk.Stack {
  readonly site: HostedSite;
  readonly hostedClient: HostedClient;

  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);

    const { stage, userPool, authDomainUrl } = props;
    const naming = new NamingGenerator(stage);

    this.site = new HostedSite(this, 'Site', {
      stage,
      siteAssetDir: props.siteAssetDir,
      restApi: props.restApi,
      authDomainUrl,
    });
    this.hostedClient = new HostedClient(this, 'HostedClient', {
      stage,
      userPool,
      distributionUrl: this.site.url,
    });
    this.site.addSiteDeployments({
      runtimeConfig: {
        stage,
        region: this.region,
        userPoolId: userPool.userPoolId,
        clientId: this.hostedClient.client.userPoolClientId,
        authDomainUrl,
        apiBasePath: '/api',
      },
    });

    for (const [key, value] of Object.entries(naming.sharedTags())) {
      cdk.Tags.of(this).add(key, value);
    }

    new cdk.CfnOutput(this, 'WebUrl', { value: this.site.url });
    new cdk.CfnOutput(this, 'WebClientId', { value: this.hostedClient.client.userPoolClientId });
    new cdk.CfnOutput(this, 'DistributionId', { value: this.site.distribution.distributionId });
    new cdk.CfnOutput(this, 'SiteBucketName', { value: this.site.bucket.bucketName });
  }
}
