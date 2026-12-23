import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { Construct } from 'constructs';
import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  METRIC_DIMENSIONS,
  METRIC_NAMESPACE,
  NamingGenerator,
  STATE_METRICS,
} from '@hecaton/core';

import type { AgentPolicyModulatorOutputs } from './agent-policy-modulator.construct.js';

/** Props for the ConfigDashboard construct. */
export interface ConfigDashboardProps {
  readonly stage: string;
  readonly configName: string;
  /** One entry per model binding: the label and the Bedrock `ModelId` value (profile entity ID). */
  readonly profiles: readonly { label: string; entityId: string }[];
  readonly alarms: AgentPolicyModulatorOutputs;
}

const PERIOD = cdk.Duration.seconds(300);
/**
 * The breaker state series uses 60 s points. At 300 s a trip and a re-arm in the same bucket
 * give a Maximum of 1, which hides the re-arm.
 */
const BREAKER_STATE_PERIOD = cdk.Duration.seconds(60);

/**
 * Per-config dashboard `hecaton-{stage}-{configName}-dashboard`. Creates one
 * `cloudwatch.Dashboard` and no other resource. Every series is built from the config name, the
 * stage and the profile entity IDs, so there is no `SEARCH` expression. Account-wide native
 * guardrail series are left out: they carry no profile or config dimension.
 */
export class ConfigDashboard extends Construct {
  readonly dashboard: cloudwatch.Dashboard;
  readonly dashboardName: string;
  /** Console URL of the dashboard. The Region may be a token at synth time. No account ID. */
  readonly consoleUrl: string;

  constructor(scope: Construct, id: string, props: ConfigDashboardProps) {
    super(scope, id);
    const { stage, configName, profiles, alarms } = props;
    const name = new NamingGenerator(stage).configDashboardName(configName);
    const runtime = BEDROCK_METRICS.runtime;

    const configDims = {
      [METRIC_DIMENSIONS.configName]: configName,
      [METRIC_DIMENSIONS.stage]: stage,
    };
    const custom = (
      metricName: string,
      statistic: string,
      label: string,
      extra: Record<string, string> = {},
      period: cdk.Duration = PERIOD,
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: METRIC_NAMESPACE,
        metricName,
        dimensionsMap: { ...configDims, ...extra },
        statistic,
        period,
        label,
      });

    const breakerState = new cloudwatch.GraphWidget({
      title: 'Breaker state',
      width: 12,
      left: [
        new cloudwatch.MathExpression({
          expression: 'FILL(m1, REPEAT)',
          usingMetrics: {
            m1: custom(
              STATE_METRICS.breakerState,
              'Maximum',
              'Breaker state (1 tripped, 0 armed)',
              {},
              BREAKER_STATE_PERIOD,
            ),
          },
          label: 'Breaker state (1 tripped, 0 armed)',
          period: BREAKER_STATE_PERIOD,
        }),
      ],
      leftYAxis: { min: 0, max: 1 },
      period: BREAKER_STATE_PERIOD,
    });

    const alarmList: cloudwatch.IAlarm[] = [
      alarms.compositeAlarm,
      alarms.speedAlarm,
      alarms.toolAlarm,
      ...alarms.perProfileAlarms.flatMap((a) => [a.tokenAlarm, a.blockAlarm, a.observationAlarm]),
    ];
    const alarmStatus = new cloudwatch.AlarmStatusWidget({
      title: 'Alarms',
      width: 12,
      height: 6,
      alarms: alarmList,
    });

    const note = new cloudwatch.TextWidget({
      width: 24,
      height: 5,
      markdown: [
        '* **Breaker state** changes only when the breaker trips or is re-armed, and shows no data before the first event in the time range.',
        '* **Alarms** shows alarm state, which can differ from breaker state: an alarm can return to OK while the breaker stays tripped until re-arm.',
        '* **Breaker trips** counts trips, not the current state. **Guardrail observations** are detect-only.',
        '* **Breaker state** uses 1-minute points, so a trip and re-arm within the same minute show as tripped, and long ranges (about a week or more) can merge points.',
        '* `GET /breakers` returns the source of truth for the current breaker state.',
      ].join('\n'),
    });

    const trips = new cloudwatch.GraphWidget({
      title: 'Breaker trips',
      width: 12,
      left: [custom(STATE_METRICS.breakerTripCount, 'Sum', 'Breaker trips')],
    });

    const grants = new cloudwatch.GraphWidget({
      title: 'Active grants',
      width: 12,
      left: [custom(STATE_METRICS.activeGrantCount, 'Maximum', 'Active grants')],
    });

    const tokenSeries = (metricName: string, verb: string): cloudwatch.Metric[] =>
      profiles.map(
        (p) =>
          new cloudwatch.Metric({
            namespace: runtime.namespace,
            metricName,
            dimensionsMap: { [runtime.modelDimension]: p.entityId },
            statistic: 'Sum',
            period: PERIOD,
            label: `${p.label} ${verb}`,
          }),
      );
    const tokens = new cloudwatch.GraphWidget({
      title: 'Token usage by model binding',
      width: 12,
      left: [
        ...tokenSeries(runtime.inputTokens, 'input tokens'),
        ...tokenSeries(runtime.outputTokens, 'output tokens'),
      ],
    });

    const observations = new cloudwatch.GraphWidget({
      title: 'Guardrail observations by profile',
      width: 12,
      left: profiles.map((p) =>
        custom(ALARM_METRICS.observation.metricName, 'Sum', `${p.label} observed`, {
          [METRIC_DIMENSIONS.profileEntityId]: p.entityId,
        }),
      ),
    });

    this.dashboardName = name;
    this.dashboard = new cloudwatch.Dashboard(this, 'Dashboard', {
      dashboardName: name,
      defaultInterval: cdk.Duration.hours(3),
      widgets: [[breakerState, alarmStatus], [note], [trips, grants], [tokens, observations]],
    });

    const region = cdk.Stack.of(this).region;
    this.consoleUrl =
      `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}` +
      `#dashboards/dashboard/${name}`;
  }
}
