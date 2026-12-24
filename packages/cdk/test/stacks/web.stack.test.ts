import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { NamingGenerator } from '@hecaton/core';
import { SharedInfraStack } from '../../lib/stacks/shared-infra.stack.js';
import { WebStack } from '../../lib/stacks/web.stack.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'site');
const env = { account: '111111111111', region: 'us-east-1' };

const app = new App();
const shared = new SharedInfraStack(app, 'Hecaton-Dev-SharedInfra', {
  stage: 'dev',
  adminEmail: 'admin@example.com',
  env,
});
const web = new WebStack(app, 'Hecaton-Dev-Web', {
  stage: 'dev',
  siteAssetDir: FIXTURE,
  userPool: shared.userPool,
  authDomainUrl: shared.authDomainUrl,
  restApi: shared.apiGateway,
  env,
});
web.addStackDependency(shared);
const template = Template.fromStack(web);
const naming = new NamingGenerator('dev');

describe('WebStack', () => {
  it('has the four outputs and no export', () => {
    const outputs = template.toJSON().Outputs as Record<string, Record<string, unknown>>;
    expect(Object.keys(outputs).sort()).toEqual([
      'DistributionId',
      'SiteBucketName',
      'WebClientId',
      'WebUrl',
    ]);
    for (const output of Object.values(outputs)) {
      expect(output.Export).toBeUndefined();
    }
  });

  it('has no output that names a secret', () => {
    const outputs = JSON.stringify(template.toJSON().Outputs);
    expect(outputs).not.toMatch(/secret|password|token/i);
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', { GenerateSecret: false });
  });

  it('applies the shared tags to the stack resources', () => {
    const tags = Object.entries(naming.sharedTags()).map(([Key, Value]) => ({ Key, Value }));
    const [bucket] = Object.values(template.findResources('AWS::S3::Bucket'));
    for (const tag of tags) {
      expect(bucket.Properties.Tags).toContainEqual(tag);
    }
    const [dist] = Object.values(template.findResources('AWS::CloudFront::Distribution'));
    for (const tag of tags) {
      expect(dist.Properties.Tags).toContainEqual(tag);
    }
  });

  it('depends on SharedInfra and synthesizes from the fixture with no packages/web/dist', () => {
    expect(web.dependencies).toContain(shared);
    expect(web.stackName).toBe(naming.stackName('Web'));
    expect(Stack.isStack(web)).toBe(true);
  });
});
