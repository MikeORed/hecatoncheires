import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as config from 'aws-cdk-lib/aws-config';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Construct } from 'constructs';
import { EnvVar, NamingGenerator } from '@hecaton/core';
import { LAMBDA_RUNTIME, ESBUILD_TARGET } from '../config/lambda-runtime.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Props for the RoleDriftRule construct. */
export interface RoleDriftRuleProps {
  /** Deployment stage. */
  stage: string;
  /** Ops_Bus that receives drift.state-detected events. */
  opsBus: events.IEventBus;
}

/**
 * Custom AWS Config rule that evaluates agent-role state (tags and permissions boundary)
 * on every IAM role configuration item change and emits drift.state-detected on the Ops_Bus.
 *
 * The rule needs a Config recorder for AWS::IAM::Role in the account. Callers that manage
 * the recorder add a dependency on `rule`.
 */
export class RoleDriftRule extends Construct {
  /** The evaluation Lambda. */
  public readonly handler: NodejsFunction;
  /** The Config rule; add a dependency on a recorder here when one is managed. */
  public readonly rule: config.CfnConfigRule;

  constructor(scope: Construct, id: string, props: RoleDriftRuleProps) {
    super(scope, id);

    const { stage, opsBus } = props;
    const naming = new NamingGenerator(stage);

    this.handler = new NodejsFunction(this, 'RoleDriftLambda', {
      functionName: naming.roleDriftLambdaName(),
      entry: join(
        __dirname,
        '..',
        '..',
        '..',
        'api',
        'src',
        'handlers',
        'evaluate-role-drift.event.ts',
      ),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        [EnvVar.STAGE]: stage,
        [EnvVar.OPS_BUS_ARN]: opsBus.eventBusArn,
      },
    });

    // PutEvaluations has no resource scoping. PutEvents is limited to the Ops_Bus.
    // No sns:Publish (the notify-drift-state rule delivers) and no IAM action (the
    // configuration item carries tags and boundary).
    this.handler.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['config:PutEvaluations'],
        resources: ['*'],
      }),
    );
    opsBus.grantPutEventsTo(this.handler);

    // Scoped by source account only, not by rule ARN. The rule depends on this
    // permission, so a sourceArn that references the rule would be a cycle.
    const permission = new lambda.CfnPermission(this, 'ConfigInvokePermission', {
      action: 'lambda:InvokeFunction',
      functionName: this.handler.functionName,
      principal: 'config.amazonaws.com',
      sourceAccount: cdk.Stack.of(this).account,
    });

    this.rule = new config.CfnConfigRule(this, 'Rule', {
      configRuleName: naming.roleDriftRuleName(),
      source: {
        owner: 'CUSTOM_LAMBDA',
        sourceIdentifier: this.handler.functionArn,
        sourceDetails: [
          {
            eventSource: 'aws.config',
            messageType: 'ConfigurationItemChangeNotification',
          },
        ],
      },
      scope: {
        complianceResourceTypes: ['AWS::IAM::Role'],
      },
    });
    this.rule.addDependency(permission);

    for (const [key, value] of Object.entries(naming.sharedTags())) {
      cdk.Tags.of(this).add(key, value);
    }
  }
}
