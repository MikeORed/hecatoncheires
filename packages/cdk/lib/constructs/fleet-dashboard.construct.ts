import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  METRIC_DIMENSIONS,
  METRIC_NAMESPACE,
  NamingGenerator,
  PIPELINE_METRICS,
  STATE_METRICS,
} from '@hecaton/core';

/** Props for the FleetDashboard construct. */
export interface FleetDashboardProps {
  /** Deployment stage. */
  stage: string;
  /** Failure_Destination queue of the Enrichment_Lambda. */
  failureQueue: sqs.IQueue;
  /** Routing_DLQ of the notification rules. */
  routingDlq: sqs.IQueue;
}

/** Period of every widget series, in seconds. */
const PERIOD_SECONDS = 300;
const PERIOD = cdk.Duration.seconds(PERIOD_SECONDS);

/**
 * Fleet_Dashboard `hecaton-{stage}-fleet` (Requirement 18).
 *
 * Native Bedrock series are selected by `SEARCH`, so new agents appear without a deploy. Custom
 * series are restricted to the stage by the `Stage` dimension. The construct reads no agent stack
 * resource, and it has no per-config drill-down widget. A widget for the current armed or tripped
 * breaker state is deferred (design decision D1): the breaker widget graphs the trip counter.
 */
export class FleetDashboard extends Construct {
  readonly dashboard: cloudwatch.Dashboard;

  constructor(scope: Construct, id: string, props: FleetDashboardProps) {
    super(scope, id);
    const { stage } = props;
    const naming = new NamingGenerator(stage);
    const { configName, stage: stageDim, profileEntityId, reason, sink } = METRIC_DIMENSIONS;
    const runtime = BEDROCK_METRICS.runtime;
    const guardrails = BEDROCK_METRICS.guardrails;

    const search = (
      label: string,
      schema: string,
      filter: string,
      statistic: string,
    ): cloudwatch.MathExpression =>
      new cloudwatch.MathExpression({
        expression: `SEARCH('{${schema}} ${filter}', '${statistic}', ${PERIOD_SECONDS})`,
        label,
        period: PERIOD,
        usingMetrics: {},
      });
    const stageFilter = `${stageDim}="${stage}"`;
    const custom = (dimensions: readonly string[]): string =>
      [METRIC_NAMESPACE, ...dimensions].join(',');

    const tokenBurn = new cloudwatch.GraphWidget({
      title: 'Token burn per profile (native Bedrock series, account and Region wide)',
      width: 12,
      left: [
        search(
          'Output tokens',
          [runtime.namespace, runtime.modelDimension].join(','),
          `MetricName="${runtime.outputTokens}"`,
          'Sum',
        ),
        search(
          'Input tokens',
          [runtime.namespace, runtime.modelDimension].join(','),
          `MetricName="${runtime.inputTokens}"`,
          'Sum',
        ),
      ],
    });

    const breakerTrips = new cloudwatch.GraphWidget({
      title: 'Breaker trips per config (trips, not current state)',
      width: 12,
      left: [
        search(
          'Breaker trips',
          custom([configName, stageDim]),
          `${stageFilter} MetricName="${STATE_METRICS.breakerTripCount}"`,
          'Sum',
        ),
      ],
    });

    const guardrailInterventions = new cloudwatch.GraphWidget({
      title:
        'Guardrail interventions per guardrail (native, account and Region wide) and detect-only observations per config',
      width: 12,
      left: [
        search(
          'Interventions',
          [guardrails.namespace, guardrails.arnDimension, guardrails.versionDimension].join(','),
          `MetricName="${guardrails.intervened}"`,
          'Sum',
        ),
        search(
          'Observed (detect-only)',
          custom([configName, profileEntityId, stageDim]),
          `${stageFilter} MetricName="${ALARM_METRICS.observation.metricName}"`,
          'Sum',
        ),
      ],
    });

    const capabilityState = new cloudwatch.GraphWidget({
      title: 'Capability state: active grants per config',
      width: 12,
      left: [
        search(
          'Active grants',
          custom([configName, stageDim]),
          `${stageFilter} MetricName="${STATE_METRICS.activeGrantCount}"`,
          'Maximum',
        ),
      ],
    });

    const pipelineHealth = new cloudwatch.GraphWidget({
      title: 'Enrichment pipeline health (account-wide for this stage)',
      width: 24,
      left: [
        search(
          'Processed',
          custom([stageDim]),
          `${stageFilter} MetricName="${PIPELINE_METRICS.processed}"`,
          'Sum',
        ),
        search(
          'Skipped',
          custom([reason, stageDim]),
          `${stageFilter} MetricName="${PIPELINE_METRICS.skipped}"`,
          'Sum',
        ),
        search(
          'Failed',
          custom([sink, stageDim]),
          `${stageFilter} MetricName="${PIPELINE_METRICS.failed}"`,
          'Sum',
        ),
        props.failureQueue.metricApproximateNumberOfMessagesVisible({
          label: 'Failure_Destination visible messages',
          period: PERIOD,
        }),
        props.routingDlq.metricApproximateNumberOfMessagesVisible({
          label: 'Routing_DLQ visible messages',
          period: PERIOD,
        }),
      ],
      right: [
        search(
          'Handler duration (ms)',
          custom([stageDim]),
          `${stageFilter} MetricName="${PIPELINE_METRICS.handlerDurationMs}"`,
          'Average',
        ),
        search(
          'Subscription lag (ms)',
          custom([stageDim]),
          `${stageFilter} MetricName="${PIPELINE_METRICS.subscriptionLagMs}"`,
          'Maximum',
        ),
        search(
          'Log delivery lag (ms)',
          custom([stageDim]),
          `${stageFilter} MetricName="${PIPELINE_METRICS.logDeliveryLagMs}"`,
          'Maximum',
        ),
      ],
    });

    this.dashboard = new cloudwatch.Dashboard(this, 'Dashboard', {
      dashboardName: naming.fleetDashboardName(),
      widgets: [
        [tokenBurn, breakerTrips],
        [guardrailInterventions, capabilityState],
        [pipelineHealth],
      ],
    });
  }
}
