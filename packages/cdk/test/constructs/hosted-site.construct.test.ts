import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import { NamingGenerator } from '@hecaton/core';
import { contentSecurityPolicy } from '../../lib/config/web.js';
import { HostedSite } from '../../lib/constructs/hosted-site.construct.js';

interface Json {
  [key: string]: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'site');
const AUTH_DOMAIN = 'https://hecaton-dev-ops.auth.us-east-1.amazoncognito.com';

function synth(): Template {
  const stack = new Stack(undefined, 'WebStack', {
    env: { account: '111111111111', region: 'us-east-1' },
  });
  const restApi = apigateway.RestApi.fromRestApiId(stack, 'Api', 'abc123');
  const site = new HostedSite(stack, 'Site', {
    stage: 'dev',
    siteAssetDir: FIXTURE,
    restApi,
    authDomainUrl: AUTH_DOMAIN,
  });
  site.addSiteDeployments({
    runtimeConfig: {
      stage: 'dev',
      region: 'us-east-1',
      userPoolId: 'us-east-1_abc123',
      clientId: 'client123',
      authDomainUrl: AUTH_DOMAIN,
      apiBasePath: '/api',
    },
  });
  return Template.fromStack(stack);
}

const template = synth();
const naming = new NamingGenerator('dev');

function distributionConfig(): Json {
  const [dist] = Object.values(template.findResources('AWS::CloudFront::Distribution'));
  return dist.Properties.DistributionConfig;
}

describe('HostedSite bucket', () => {
  it('is private, TLS-only, S3-encrypted, not a website and auto-deleted', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
        ],
      },
      Tags: Match.arrayWith([{ Key: 'aws-cdk:auto-delete-objects', Value: 'true' }]),
    });
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Delete',
      UpdateReplacePolicy: 'Delete',
    });
    const [bucket] = Object.values(template.findResources('AWS::S3::Bucket'));
    expect(bucket.Properties.WebsiteConfiguration).toBeUndefined();
    template.resourceCountIs('Custom::S3AutoDeleteObjects', 1);
  });

  it('allows GetObject for CloudFront by source ARN, denies non-TLS, and never lists', () => {
    const policies = Object.values(template.findResources('AWS::S3::BucketPolicy'));
    expect(policies).toHaveLength(1);
    const statements = policies[0].Properties.PolicyDocument.Statement as Array<Json>;
    const tls = statements.filter((s) => s.Effect === 'Deny');
    expect(tls).toHaveLength(1);
    expect(tls[0].Condition).toEqual({ Bool: { 'aws:SecureTransport': 'false' } });
    const oac = statements.filter((s) => s.Principal?.Service === 'cloudfront.amazonaws.com');
    expect(oac).toHaveLength(1);
    expect(oac[0].Action).toBe('s3:GetObject');
    expect(oac[0].Condition.StringEquals['AWS:SourceArn']).toBeDefined();
    // The auto-delete provider role also appears in this policy; only CloudFront's statement is checked.
    expect(oac[0].Action).not.toContain('s3:ListBucket');
  });
});

describe('HostedSite distribution', () => {
  it('has the default behavior with caching, compression, redirect and the fallback function', () => {
    const behavior = distributionConfig().DefaultCacheBehavior;
    expect(behavior.CachePolicyId).toBe('658327ea-f89d-4fab-a63d-7e88639e58f6');
    expect(behavior.Compress).toBe(true);
    expect(behavior.ViewerProtocolPolicy).toBe('redirect-to-https');
    expect(behavior.FunctionAssociations).toEqual([
      {
        EventType: 'viewer-request',
        FunctionARN: { 'Fn::GetAtt': [expect.any(String), 'FunctionARN'] },
      },
    ]);
    template.hasResourceProperties('AWS::CloudFront::Function', {
      Name: naming.spaFallbackFunctionName(),
      FunctionConfig: { Runtime: 'cloudfront-js-2.0' },
    });
  });

  it('has the /api/* behavior on the execute-api origin with the rewrite function', () => {
    const config = distributionConfig();
    const behaviors = config.CacheBehaviors as Array<Json>;
    expect(behaviors).toHaveLength(1);
    const api = behaviors[0];
    expect(api.PathPattern).toBe('/api/*');
    expect(api.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad');
    expect(api.OriginRequestPolicyId).toBe('b689b0a8-53d0-40ab-baf2-68738e2966ac');
    expect(api.ViewerProtocolPolicy).toBe('redirect-to-https');
    expect([...api.AllowedMethods].sort()).toEqual(
      ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'].sort(),
    );
    expect(api.FunctionAssociations).toHaveLength(1);
    expect(api.FunctionAssociations[0].EventType).toBe('viewer-request');
    template.hasResourceProperties('AWS::CloudFront::Function', {
      Name: naming.apiRewriteFunctionName(),
      FunctionConfig: { Runtime: 'cloudfront-js-2.0' },
    });
    const origin = (config.Origins as Array<Json>).find((o) => o.CustomOriginConfig !== undefined);
    expect(origin?.CustomOriginConfig.OriginProtocolPolicy).toBe('https-only');
    expect(JSON.stringify(origin?.DomainName)).toContain('abc123');
    expect(JSON.stringify(origin?.DomainName)).toContain('.execute-api.');
  });

  it('has no custom error responses and no Lambda@Edge association', () => {
    const config = distributionConfig();
    expect(config.CustomErrorResponses).toBeUndefined();
    expect(JSON.stringify(config)).not.toContain('LambdaFunctionAssociations');
  });

  it('attaches the Headers_Policy to both behaviors with the required headers', () => {
    const config = distributionConfig();
    const defaultPolicy = config.DefaultCacheBehavior.ResponseHeadersPolicyId;
    expect(config.CacheBehaviors[0].ResponseHeadersPolicyId).toEqual(defaultPolicy);
    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: {
        Name: naming.webHeadersPolicyName(),
        SecurityHeadersConfig: {
          StrictTransportSecurity: {
            AccessControlMaxAgeSec: 63072000,
            Override: true,
            IncludeSubdomains: false,
            Preload: false,
          },
          ContentTypeOptions: { Override: true },
          FrameOptions: { FrameOption: 'DENY', Override: true },
          ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
          ContentSecurityPolicy: {
            ContentSecurityPolicy: contentSecurityPolicy({
              region: 'us-east-1',
              authDomainUrl: AUTH_DOMAIN,
            }),
            Override: true,
          },
        },
      },
    });
  });
});

describe('HostedSite deployments', () => {
  const deployments = (): Record<string, Json> =>
    template.findResources('Custom::CDKBucketDeployment');

  function byPrefix(prefix: string | undefined): Json {
    const found = Object.values(deployments()).filter(
      (d) => d.Properties.DestinationBucketKeyPrefix === prefix,
    );
    expect(found).toHaveLength(1);
    return found[0];
  }

  it('uploads assets/ with a one-year immutable cache and no prune', () => {
    const assets = byPrefix('assets/');
    expect(assets.Properties.SystemMetadata['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(assets.Properties.Prune).toBe(false);
    expect(assets.Properties.DistributionId).toBeUndefined();
  });

  it('uploads the root files and config.json with no-cache, no prune and an invalidation', () => {
    const root = byPrefix(undefined);
    expect(root.Properties.SystemMetadata['cache-control']).toBe('no-cache');
    expect(root.Properties.Prune).toBe(false);
    expect(root.Properties.DistributionId).toBeDefined();
    expect(root.Properties.DistributionPaths).toEqual(['/*']);
  });

  it('makes SiteRoot depend on SiteAssets', () => {
    const entries = Object.entries(deployments());
    const assetsId = entries.find(
      ([, d]) => d.Properties.DestinationBucketKeyPrefix === 'assets/',
    )![0];
    const root = entries.find(([, d]) => d.Properties.DestinationBucketKeyPrefix === undefined)![1];
    expect(root.DependsOn).toContain(assetsId);
  });
});
