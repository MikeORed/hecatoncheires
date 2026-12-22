import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as cr from 'aws-cdk-lib/custom-resources';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Construct } from 'constructs';
import { LAMBDA_RUNTIME, ESBUILD_TARGET } from '../config/lambda-runtime.js';
import {
  validateDetectionThresholds,
  type DetectionThresholds,
} from '../config/detection-thresholds.js';
import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  DETECTION_DEFAULTS,
  DETECTION_LIMITS,
  EnvVar,
  METRIC_DIMENSIONS,
  NamingGenerator,
} from '@hecaton/core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** A single profile binding with optional per-profile thresholds. */
export interface ProfileBinding {
  profileEntityId: string;
  profileArn: string;
  modelId: string;
  label: string;
  thresholds?: { outputTokensPerHour: number };
}

/** Props for the AgentPolicyModulator construct. */
export interface AgentPolicyModulatorProps {
  configName: string;
  profileBindings: ProfileBinding[];
  agentRole: iam.IRole;
  agentType: string;
  guardrailId: string;
  /**
   * ARN of the agent guardrail, used as the `GuardrailArn` dimension value of the block alarms.
   * `AgentConfigStack` passes the deploy-time token `CfnGuardrail.attrGuardrailArn`.
   */
  guardrailArn: string;
  breakerLambda: lambda.IFunction;
  agentRegistryTable: dynamodb.ITable;
  stage: string;
  /** Agent-level default thresholds. */
  thresholds: {
    outputTokensPerHour: number;
    guardrailBlocksPer10Min: number;
    guardrailObservationsPerHour: number;
  };
  /** Speed_Alarm and Tool_Alarm values. Defaults to `DETECTION_DEFAULTS`. */
  detection?: DetectionThresholds;
}

/** Typed outputs from the AgentPolicyModulator construct. */
export interface AgentPolicyModulatorOutputs {
  perProfileAlarms: Array<{
    label: string;
    tokenAlarm: cloudwatch.IAlarm;
    blockAlarm: cloudwatch.IAlarm;
    observationAlarm: cloudwatch.IAlarm;
  }>;
  /** The per-config Speed_Alarm on the `Invocations` projection. */
  speedAlarm: cloudwatch.IAlarm;
  /** The per-config Tool_Alarm on the `TripToolUseCount` projection. */
  toolAlarm: cloudwatch.IAlarm;
  compositeAlarm: cloudwatch.CompositeAlarm;
}

/**
 * AgentPolicyModulator construct — composes per-profile CloudWatch alarms
 * with a single composite alarm that targets the shared Breaker Lambda,
 * and deploys a RegistrySeed custom resource that manages the agent's
 * registry records.
 *
 * The namespace, metric name, and dimension names of each alarm come from
 * `ALARM_METRICS` in `@hecaton/core` (Requirement 27.5); this construct
 * supplies the dimension values.
 */
export class AgentPolicyModulator extends Construct {
  readonly outputs: AgentPolicyModulatorOutputs;

  constructor(scope: Construct, id: string, props: AgentPolicyModulatorProps) {
    super(scope, id);

    // --- Validation ---
    if (!props.configName || props.configName.trim().length === 0) {
      throw new Error('AgentPolicyModulator: configName must be non-empty');
    }
    if (!props.profileBindings || props.profileBindings.length === 0) {
      throw new Error('AgentPolicyModulator: profileBindings must be non-empty');
    }
    this.validateThresholds(props.thresholds);
    const detection: DetectionThresholds = props.detection ?? DETECTION_DEFAULTS;
    validateDetectionThresholds(detection);

    const naming = new NamingGenerator(props.stage);

    // --- Per-Profile CloudWatch Alarms ---
    const allAlarms: cloudwatch.IAlarm[] = [];
    const perProfileAlarms: AgentPolicyModulatorOutputs['perProfileAlarms'] = [];
    const componentNames: string[] = [];

    for (const binding of props.profileBindings) {
      const names = naming.perProfileAlarmNames(props.configName, binding.label);
      const effectiveTokenThreshold =
        binding.thresholds?.outputTokensPerHour ?? props.thresholds.outputTokensPerHour;

      // Dimension values of this profile's alarms, keyed by dimension name. Each alarm takes
      // the names that its ALARM_METRICS entry lists (see alarmDimensionsMap).
      const dimensionValues = {
        // Bedrock reports application inference profile traffic under ModelId = entity ID.
        [BEDROCK_METRICS.runtime.modelDimension]: binding.profileEntityId,
        [BEDROCK_METRICS.guardrails.arnDimension]: props.guardrailArn,
        // DRAFT is the guardrailVersion that the harness guardrailConfig sets in
        // agentcore-managed.stack.ts. Whether Bedrock publishes InvocationsIntervened under this
        // GuardrailVersion value is not verified yet (O9); the dev hand-off (Task 4.11) checks it.
        [BEDROCK_METRICS.guardrails.versionDimension]: BEDROCK_METRICS.guardrails.defaultVersion,
        // The values that the Enrichment_Lambda metric projection emits: the canonical config
        // name, the CDK stage name (the Lambda's STAGE variable), and the profile entity ID.
        [METRIC_DIMENSIONS.configName]: props.configName,
        [METRIC_DIMENSIONS.stage]: props.stage,
        [METRIC_DIMENSIONS.profileEntityId]: binding.profileEntityId,
      };

      const tokenAlarm = new cloudwatch.Alarm(this, `TokenAlarm-${binding.label}`, {
        alarmName: names.token,
        metric: new cloudwatch.Metric({
          namespace: ALARM_METRICS.token.namespace,
          metricName: ALARM_METRICS.token.metricName,
          dimensionsMap: alarmDimensionsMap(
            names.token,
            ALARM_METRICS.token.dimensions,
            dimensionValues,
          ),
          statistic: 'Sum',
          period: cdk.Duration.seconds(3600),
        }),
        threshold: effectiveTokenThreshold,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });

      // Guardrail metrics have no profile dimension. With several profiles, every block alarm of
      // the agent reads the same series: all interventions of the agent guardrail.
      const blockAlarm = new cloudwatch.Alarm(this, `BlockAlarm-${binding.label}`, {
        alarmName: names.block,
        metric: new cloudwatch.Metric({
          namespace: ALARM_METRICS.block.namespace,
          metricName: ALARM_METRICS.block.metricName,
          dimensionsMap: alarmDimensionsMap(
            names.block,
            ALARM_METRICS.block.dimensions,
            dimensionValues,
          ),
          statistic: 'Sum',
          period: cdk.Duration.seconds(600),
        }),
        threshold: props.thresholds.guardrailBlocksPer10Min,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });

      // GuardrailObservedCount is a custom metric that the Enrichment_Lambda metric projection
      // publishes. Until that Lambda is deployed, this alarm reads no data and stays OK under
      // notBreaching (Requirement 27.4).
      const observationAlarm = new cloudwatch.Alarm(this, `ObservationAlarm-${binding.label}`, {
        alarmName: names.observation,
        metric: new cloudwatch.Metric({
          namespace: ALARM_METRICS.observation.namespace,
          metricName: ALARM_METRICS.observation.metricName,
          dimensionsMap: alarmDimensionsMap(
            names.observation,
            ALARM_METRICS.observation.dimensions,
            dimensionValues,
          ),
          statistic: 'Sum',
          period: cdk.Duration.seconds(3600),
        }),
        threshold: props.thresholds.guardrailObservationsPerHour,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });

      allAlarms.push(tokenAlarm, blockAlarm, observationAlarm);
      componentNames.push(names.token, names.block, names.observation);
      perProfileAlarms.push({ label: binding.label, tokenAlarm, blockAlarm, observationAlarm });
    }

    // --- Speed_Alarm: one per config, because Invocations has no profile dimension ---
    const speedAlarmName = naming.speedAlarmName(props.configName);
    const speedAlarm = new cloudwatch.Alarm(this, 'SpeedAlarm', {
      alarmName: speedAlarmName,
      metric: new cloudwatch.Metric({
        namespace: ALARM_METRICS.speed.namespace,
        metricName: ALARM_METRICS.speed.metricName,
        dimensionsMap: alarmDimensionsMap(speedAlarmName, ALARM_METRICS.speed.dimensions, {
          [METRIC_DIMENSIONS.configName]: props.configName,
          [METRIC_DIMENSIONS.stage]: props.stage,
        }),
        statistic: 'Sum',
        period: cdk.Duration.seconds(detection.speed.periodSeconds),
      }),
      threshold: detection.speed.threshold,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    allAlarms.push(speedAlarm);
    componentNames.push(speedAlarmName);

    // --- Tool_Alarm: one per config. It exists with an empty catalog too; the metric then
    // reads no data and the alarm stays OK under notBreaching. ---
    const toolAlarmName = naming.toolAlarmName(props.configName);
    const toolAlarm = new cloudwatch.Alarm(this, 'ToolAlarm', {
      alarmName: toolAlarmName,
      metric: new cloudwatch.Metric({
        namespace: ALARM_METRICS.tool.namespace,
        metricName: ALARM_METRICS.tool.metricName,
        dimensionsMap: alarmDimensionsMap(toolAlarmName, ALARM_METRICS.tool.dimensions, {
          [METRIC_DIMENSIONS.configName]: props.configName,
          [METRIC_DIMENSIONS.stage]: props.stage,
        }),
        statistic: 'Sum',
        period: cdk.Duration.seconds(detection.tool.periodSeconds),
      }),
      threshold: detection.tool.threshold,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    allAlarms.push(toolAlarm);
    componentNames.push(toolAlarmName);

    assertCompositeWithinLimits(componentNames);

    // --- Composite Alarm → Breaker Lambda ---
    const compositeAlarm = new cloudwatch.CompositeAlarm(this, 'CompositeAlarm', {
      compositeAlarmName: naming.compositeAlarmName(props.configName),
      alarmRule: cloudwatch.AlarmRule.anyOf(...allAlarms),
    });

    const compositeAction: cloudwatch.IAlarmAction = {
      bind: () => ({ alarmActionArn: props.breakerLambda.functionArn }),
    };
    compositeAlarm.addAlarmAction(compositeAction);

    // --- RegistrySeed Custom Resource ---
    const registrySeedHandler = new NodejsFunction(this, 'RegistrySeedHandler', {
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 128,
      timeout: cdk.Duration.seconds(30),
      entry: join(__dirname, '..', 'lambda', 'registry-seed.handler.ts'),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: props.agentRegistryTable.tableName,
      },
    });

    // Grant DynamoDB permissions to seed handler
    props.agentRegistryTable.grant(
      registrySeedHandler,
      'dynamodb:PutItem',
      'dynamodb:GetItem',
      'dynamodb:DeleteItem',
      'dynamodb:TransactWriteItems',
    );

    const provider = new cr.Provider(this, 'RegistrySeedProvider', {
      onEventHandler: registrySeedHandler,
    });

    const registrySeedCR = new cdk.CustomResource(this, 'RegistrySeed', {
      serviceToken: provider.serviceToken,
      properties: {
        configName: props.configName,
        roleName: props.agentRole.roleName,
        profiles: props.profileBindings.map((b) => ({
          profileEntityId: b.profileEntityId,
          profileArn: b.profileArn,
          modelId: b.modelId,
          label: b.label,
        })),
        agentType: props.agentType,
        guardrailId: props.guardrailId,
        // Bump when the registry-seed handler's write logic changes so
        // CloudFormation re-invokes onUpdate (a code-only change to the handler
        // does not otherwise change the custom resource's properties, so the
        // seeded record would not be refreshed). v2: #META now carries the
        // `profiles` List attribute the AgentRegistryAdapter reads back.
        handlerVersion: '2',
      },
    });

    // Expose agentId as CfnOutput
    const agentId = registrySeedCR.getAttString('agentId');
    new cdk.CfnOutput(this, 'AgentId', {
      value: agentId,
      exportName: `${cdk.Stack.of(this).stackName}-agentId`,
    });

    // --- Outputs ---
    // The values are the effective ones that the Speed_Alarm and Tool_Alarm use.
    const stackName = cdk.Stack.of(this).stackName;
    const detectionOutputs: Record<string, number> = {
      SpeedAlarmThreshold: detection.speed.threshold,
      SpeedAlarmPeriodSeconds: detection.speed.periodSeconds,
      ToolAlarmThreshold: detection.tool.threshold,
      ToolAlarmPeriodSeconds: detection.tool.periodSeconds,
    };
    for (const [outputId, value] of Object.entries(detectionOutputs)) {
      new cdk.CfnOutput(this, outputId, {
        value: String(value),
        exportName: `${stackName}-${outputId}`,
      });
    }

    this.outputs = { perProfileAlarms, speedAlarm, toolAlarm, compositeAlarm };
  }

  private validateThresholds(thresholds: AgentPolicyModulatorProps['thresholds']): void {
    const entries = Object.entries(thresholds) as [string, number][];
    for (const [key, value] of entries) {
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(
          `AgentPolicyModulator: thresholds.${key} must be a positive integer, got ${value}`,
        );
      }
    }
  }
}

/** Estimated characters that one `ALARM(arn)` reference adds to a rule, beyond the alarm name. */
const RULE_OVERHEAD_PER_COMPONENT = 72;

/**
 * Throws when a composite alarm would exceed the CloudWatch limits: 100 component alarms, or a
 * rule expression longer than 10,240 characters. The length is estimated as the sum of
 * `name.length + 72` over the components.
 */
export function assertCompositeWithinLimits(alarmNames: readonly string[]): void {
  const count = alarmNames.length;
  const estimatedLength = alarmNames.reduce(
    (sum, name) => sum + name.length + RULE_OVERHEAD_PER_COMPONENT,
    0,
  );
  const { maxCompositeComponents, maxCompositeRuleLength } = DETECTION_LIMITS;
  if (count > maxCompositeComponents || estimatedLength > maxCompositeRuleLength) {
    throw new Error(
      `AgentPolicyModulator: composite alarm exceeds CloudWatch limits: ${count} alarms (limit ${maxCompositeComponents}), rule length estimate ${estimatedLength} (limit ${maxCompositeRuleLength})`,
    );
  }
}

/**
 * Builds the dimension map of one breaker alarm metric. The keys are the dimension names that
 * the alarm's `ALARM_METRICS` entry lists, and `values` supplies the value of each name. The type
 * of `values` requires a value for every listed name, and synthesis fails when a value is missing
 * or blank, so a change to `ALARM_METRICS` cannot silently drop a dimension.
 */
function alarmDimensionsMap<D extends string>(
  alarmName: string,
  dimensionNames: readonly D[],
  values: Readonly<Record<NoInfer<D>, string>>,
): Record<string, string> {
  const dimensionsMap: Record<string, string> = {};
  for (const name of dimensionNames) {
    const value: string | undefined = values[name];
    if (value === undefined || value.trim().length === 0) {
      throw new Error(
        `AgentPolicyModulator: alarm ${alarmName} has no value for dimension ${name}`,
      );
    }
    dimensionsMap[name] = value;
  }
  return dimensionsMap;
}
