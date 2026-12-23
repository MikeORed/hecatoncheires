import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { NamingGenerator } from '@hecaton/core';
import { ConfigRecorder } from '../../lib/constructs/config-recorder.construct.js';

// ---------------------------------------------------------------------------
// ConfigRecorder construct assertion tests
// Validates: Requirements 4.1, 4.2, 4.3, 4.5
// ---------------------------------------------------------------------------

const STAGE = 'test';
const naming = new NamingGenerator(STAGE);

const stack = new Stack(new App(), 'TestStack', {
  env: { account: '123456789012', region: 'us-east-1' },
});
new ConfigRecorder(stack, 'ConfigRecorder', { stage: STAGE });
const template = Template.fromStack(stack);

describe('ConfigRecorder construct', () => {
  it('records AWS::IAM::Role only, without global or all-supported types', () => {
    template.resourceCountIs('AWS::Config::ConfigurationRecorder', 1);
    template.hasResourceProperties('AWS::Config::ConfigurationRecorder', {
      Name: naming.configRecorderName(),
      RecordingGroup: {
        AllSupported: false,
        IncludeGlobalResourceTypes: false,
        ResourceTypes: ['AWS::IAM::Role'],
      },
    });
  });

  it('creates a delivery channel named by the NamingGenerator, in parallel with the recorder', () => {
    template.resourceCountIs('AWS::Config::DeliveryChannel', 1);
    template.hasResourceProperties('AWS::Config::DeliveryChannel', {
      Name: naming.configDeliveryChannelName(),
      S3BucketName: Match.anyValue(),
    });
    const channel = Object.values(template.findResources('AWS::Config::DeliveryChannel'))[0];
    const recorder = Object.values(template.findResources('AWS::Config::ConfigurationRecorder'))[0];
    const channelIds = Object.keys(template.findResources('AWS::Config::DeliveryChannel'));
    const bucketPolicyIds = Object.keys(template.findResources('AWS::S3::BucketPolicy'));
    // Either ordering deadlocks, so neither resource depends on the other.
    expect(channel.DependsOn).toEqual(expect.arrayContaining(bucketPolicyIds));
    const recorderIds = Object.keys(template.findResources('AWS::Config::ConfigurationRecorder'));
    for (const id of recorderIds) expect(channel.DependsOn ?? []).not.toContain(id);
    for (const id of channelIds) expect(recorder.DependsOn ?? []).not.toContain(id);
  });

  it('assumes the recorder role from config.amazonaws.com in this account only', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Principal: { Service: 'config.amazonaws.com' },
            Condition: { StringEquals: { 'aws:SourceAccount': '123456789012' } },
          }),
        ],
      },
    });
  });

  describe('delivery bucket', () => {
    it('is retained, encrypted, and blocks public access', () => {
      template.resourceCountIs('AWS::S3::Bucket', 1);
      const bucket = Object.values(template.findResources('AWS::S3::Bucket'))[0];
      expect(bucket.DeletionPolicy).toBe('Retain');
      expect(bucket.UpdateReplacePolicy).toBe('Retain');
      template.hasResourceProperties('AWS::S3::Bucket', {
        BucketEncryption: Match.anyValue(),
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
      });
    });

    it('expires objects after 30 days', () => {
      template.hasResourceProperties('AWS::S3::Bucket', {
        LifecycleConfiguration: {
          Rules: [Match.objectLike({ ExpirationInDays: 30, Status: 'Enabled' })],
        },
      });
    });

    it('denies requests without TLS', () => {
      template.hasResourceProperties('AWS::S3::BucketPolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Deny',
              Condition: { Bool: { 'aws:SecureTransport': 'false' } },
            }),
          ]),
        },
      });
    });

    it('lets Config write only under its AWSLogs prefix for this account', () => {
      template.hasResourceProperties('AWS::S3::BucketPolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Allow',
              Action: 's3:PutObject',
              Principal: { Service: 'config.amazonaws.com' },
              Resource: Match.objectLike({
                'Fn::Join': ['', Match.arrayWith(['/AWSLogs/123456789012/Config/*'])],
              }),
            }),
          ]),
        },
      });
    });
  });

  it('grants the recorder role s3:PutObject on the Config prefix only', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: [
          {
            Effect: 'Allow',
            Action: 's3:PutObject',
            Resource: {
              'Fn::Join': ['', [Match.anyValue(), '/AWSLogs/123456789012/Config/*']],
            },
          },
        ],
      },
      Roles: [{ Ref: Match.stringLikeRegexp('RecorderRole') }],
    });
    const policies = Object.values(template.findResources('AWS::IAM::Policy'));
    const actions = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .flatMap((s: { Action: string | string[] }) =>
        Array.isArray(s.Action) ? s.Action : [s.Action],
      );
    expect(actions).toEqual(['s3:PutObject']);
    expect(actions.some((a: string) => a.startsWith('s3:DeleteObject'))).toBe(false);
    expect(actions).not.toContain('s3:AbortMultipartUpload');
    expect(actions.some((a: string) => a.includes('*'))).toBe(false);
  });

  it('carries the shared tags', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      Tags: Match.arrayWith([
        { Key: `${naming.projectFullName}:managed`, Value: 'true' },
        { Key: `${naming.projectFullName}:stage`, Value: STAGE },
      ]),
    });
  });
});
