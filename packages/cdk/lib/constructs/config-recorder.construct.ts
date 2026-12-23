import * as cdk from 'aws-cdk-lib';
import * as config from 'aws-cdk-lib/aws-config';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { NamingGenerator } from '@hecaton/core';

/** Days a Config delivery object is kept before the lifecycle rule expires it. */
const DELIVERY_RETENTION_DAYS = 30;

/** Props for the ConfigRecorder construct. */
export interface ConfigRecorderProps {
  /** Deployment stage. */
  stage: string;
}

/**
 * AWS Config recorder for `AWS::IAM::Role` only, with its recorder role, delivery channel and
 * delivery bucket. A Config recorder is one per account and Region, so SharedInfraStack
 * creates this only when `manageConfigRecorder` is true.
 */
export class ConfigRecorder extends Construct {
  /** The configuration recorder; the drift rule depends on it. */
  public readonly recorder: config.CfnConfigurationRecorder;
  /** The delivery channel; the drift rule depends on it. */
  public readonly deliveryChannel: config.CfnDeliveryChannel;
  /** The delivery bucket (retained on stack deletion). */
  public readonly deliveryBucket: s3.Bucket;
  /** The role Config assumes to record. */
  public readonly recorderRole: iam.Role;

  constructor(scope: Construct, id: string, props: ConfigRecorderProps) {
    super(scope, id);

    const naming = new NamingGenerator(props.stage);
    const stack = cdk.Stack.of(this);

    this.deliveryBucket = new s3.Bucket(this, 'DeliveryBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'ExpireConfigDeliveryObjects',
          enabled: true,
          expiration: cdk.Duration.days(DELIVERY_RETENTION_DAYS),
        },
      ],
    });

    this.recorderRole = new iam.Role(this, 'RecorderRole', {
      assumedBy: new iam.ServicePrincipal('config.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': stack.account } },
      }),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWS_ConfigRole')],
    });
    // Narrow grant: PutObject on the Config prefix only. grantWrite would add DeleteObject* and
    // AbortMultipartUpload on the whole bucket.
    this.recorderRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject'],
        resources: [this.deliveryBucket.arnForObjects(`AWSLogs/${stack.account}/Config/*`)],
      }),
    );

    // Config writes snapshots and history files as its service principal.
    this.deliveryBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('config.amazonaws.com')],
        actions: ['s3:GetBucketAcl', 's3:ListBucket'],
        resources: [this.deliveryBucket.bucketArn],
        conditions: { StringEquals: { 'aws:SourceAccount': stack.account } },
      }),
    );
    this.deliveryBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('config.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [this.deliveryBucket.arnForObjects(`AWSLogs/${stack.account}/Config/*`)],
        conditions: {
          StringEquals: {
            'aws:SourceAccount': stack.account,
            's3:x-amz-acl': 'bucket-owner-full-control',
          },
        },
      }),
    );

    this.recorder = new config.CfnConfigurationRecorder(this, 'Recorder', {
      name: naming.configRecorderName(),
      roleArn: this.recorderRole.roleArn,
      recordingGroup: {
        allSupported: false,
        includeGlobalResourceTypes: false,
        resourceTypes: ['AWS::IAM::Role'],
      },
    });

    this.deliveryChannel = new config.CfnDeliveryChannel(this, 'DeliveryChannel', {
      name: naming.configDeliveryChannelName(),
      s3BucketName: this.deliveryBucket.bucketName,
    });
    // No dependency between the recorder and the channel, in either direction. The recorder
    // handler cannot start the recorder until a channel exists, and PutDeliveryChannel needs an
    // existing recorder, so any ordering deadlocks. Created in parallel, both calls succeed.
    this.deliveryChannel.node.addDependency(this.deliveryBucket.policy ?? this.deliveryBucket);

    for (const [key, value] of Object.entries(naming.sharedTags())) {
      cdk.Tags.of(this).add(key, value);
    }
  }
}
