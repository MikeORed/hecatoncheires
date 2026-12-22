import { NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import { loadAssembly, SYNTH_SCENARIOS, type CloudFormationTemplate } from '../support/synth.js';

/**
 * Config drift resources (Requirements 4.5, 4.6, 5.1, 5.2): the recorder, delivery channel and
 * delivery bucket exist only when the stage manages the recorder, and the rule is scoped to IAM
 * roles. The bucket is private, SSL-only, expiring and retained.
 */

type Resources = NonNullable<CloudFormationTemplate['Resources']>;

async function sharedResources(scenario: keyof typeof SYNTH_SCENARIOS): Promise<Resources> {
  const { stage } = SYNTH_SCENARIOS[scenario];
  const naming = new NamingGenerator(stage);
  const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
  const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
  if (!resources) throw new Error('No SharedInfra template');
  return resources;
}

const ofType = (resources: Resources, type: string): Resources[string][] =>
  Object.values(resources).filter((r) => r.Type === type);

describe('Config drift resources', () => {
  it('scopes the rule to IAM roles with a custom Lambda source on configuration changes', async () => {
    for (const scenario of ['default', 'recorder'] as const) {
      const rules = ofType(await sharedResources(scenario), 'AWS::Config::ConfigRule');
      expect(rules).toHaveLength(1);
      const props = rules[0]?.Properties as {
        Scope?: { ComplianceResourceTypes?: string[] };
        Source?: { Owner?: string; SourceDetails?: { MessageType?: string }[] };
      };
      expect(props.Scope?.ComplianceResourceTypes).toEqual(['AWS::IAM::Role']);
      expect(props.Source?.Owner).toBe('CUSTOM_LAMBDA');
      expect(props.Source?.SourceDetails?.map((d) => d.MessageType)).toEqual([
        'ConfigurationItemChangeNotification',
      ]);
    }
  });

  it('creates no recorder, delivery channel or delivery bucket by default', async () => {
    const resources = await sharedResources('default');
    expect(ofType(resources, 'AWS::Config::ConfigurationRecorder')).toEqual([]);
    expect(ofType(resources, 'AWS::Config::DeliveryChannel')).toEqual([]);
    expect(JSON.stringify(resources)).not.toContain('ExpireConfigDeliveryObjects');
  });

  it('records only AWS::IAM::Role when the recorder is managed', async () => {
    const resources = await sharedResources('recorder');
    const recorders = ofType(resources, 'AWS::Config::ConfigurationRecorder');
    expect(recorders).toHaveLength(1);
    expect(recorders[0]?.Properties?.RecordingGroup).toMatchObject({
      AllSupported: false,
      ResourceTypes: ['AWS::IAM::Role'],
    });
    expect(ofType(resources, 'AWS::Config::DeliveryChannel')).toHaveLength(1);
  });

  it('makes the delivery bucket private, SSL-only, expiring and retained', async () => {
    const resources = await sharedResources('recorder');
    const [id, bucket] = Object.entries(resources).find(
      ([, r]) =>
        r.Type === 'AWS::S3::Bucket' &&
        JSON.stringify(r.Properties?.LifecycleConfiguration).includes(
          'ExpireConfigDeliveryObjects',
        ),
    ) ?? [undefined, undefined];
    if (!id || !bucket) throw new Error('No Config delivery bucket');

    expect(bucket.Properties?.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(JSON.stringify(bucket.Properties?.LifecycleConfiguration)).toContain(
      '"ExpirationInDays":30',
    );
    expect((bucket as { DeletionPolicy?: string }).DeletionPolicy).toBe('Retain');

    const policy = Object.values(resources).find(
      (r) =>
        r.Type === 'AWS::S3::BucketPolicy' &&
        (r.Properties?.Bucket as { Ref?: string } | undefined)?.Ref === id,
    );
    const text = JSON.stringify(policy?.Properties?.PolicyDocument);
    expect(text).toContain('"aws:SecureTransport":"false"');
  });
});
