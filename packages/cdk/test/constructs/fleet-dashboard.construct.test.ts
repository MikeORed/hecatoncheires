import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Template } from 'aws-cdk-lib/assertions';
import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  METRIC_NAMESPACE,
  NamingGenerator,
  PIPELINE_METRICS,
  STATE_METRICS,
} from '@hecaton/core';
import { FleetDashboard } from '../../lib/constructs/fleet-dashboard.construct.js';

// Validates: Requirements 18.1-18.8, 18.10, 28.8

const STAGE = 'test';
const naming = new NamingGenerator(STAGE);

const stack = new Stack(new App(), 'TestStack');
new FleetDashboard(stack, 'FleetDashboard', {
  stage: STAGE,
  failureQueue: new sqs.Queue(stack, 'Failure'),
  routingDlq: new sqs.Queue(stack, 'Dlq'),
});
const template = Template.fromStack(stack);

interface Widget {
  type: string;
  properties: { title: string; metrics: unknown[] };
}

/** Renders the dashboard body, replacing intrinsic references, and parses its widgets. */
function widgets(): Widget[] {
  const resources = Object.values(template.findResources('AWS::CloudWatch::Dashboard'));
  expect(resources).toHaveLength(1);
  const body = resources[0].Properties.DashboardBody as { 'Fn::Join': [string, unknown[]] };
  const text = body['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'REF')).join('');
  return (JSON.parse(text) as { widgets: Widget[] }).widgets;
}

const metricsText = (w: Widget): string => JSON.stringify(w.properties.metrics);

describe('FleetDashboard', () => {
  it('is named by the NamingGenerator', () => {
    template.hasResourceProperties('AWS::CloudWatch::Dashboard', {
      DashboardName: naming.fleetDashboardName(),
    });
  });

  it('has exactly five widgets with the expected metric names', () => {
    const all = widgets();
    expect(all).toHaveLength(5);
    const [token, trips, guardrail, state, pipeline] = all.map(metricsText);
    expect(token).toContain(BEDROCK_METRICS.runtime.namespace);
    expect(token).toContain(BEDROCK_METRICS.runtime.modelDimension);
    expect(token).toContain(BEDROCK_METRICS.runtime.outputTokens);
    expect(trips).toContain(STATE_METRICS.breakerTripCount);
    expect(guardrail).toContain(BEDROCK_METRICS.guardrails.intervened);
    expect(guardrail).toContain(BEDROCK_METRICS.guardrails.arnDimension);
    expect(guardrail).toContain(ALARM_METRICS.observation.metricName);
    expect(state).toContain(STATE_METRICS.activeGrantCount);
    for (const name of Object.values(PIPELINE_METRICS)) expect(pipeline).toContain(name);
    expect(pipeline).toContain('ApproximateNumberOfMessagesVisible');
    expect(pipeline).toContain(METRIC_NAMESPACE);
  });

  it('graphs log delivery lag as a Maximum search on the right axis of the pipeline widget', () => {
    const pipeline = widgets()[4];
    const entry = (pipeline.properties.metrics as unknown[]).find((m) =>
      JSON.stringify(m).includes(PIPELINE_METRICS.logDeliveryLagMs),
    );
    expect(entry).toBeDefined();
    const text = JSON.stringify(entry);
    expect(text).toContain('Log delivery lag (ms)');
    expect(text).toContain(`'Maximum', 300`);
    expect(text).toContain('"yAxis":"right"');
  });

  it('titles state trips, scope, and native account-wide series', () => {
    const titles = widgets().map((w) => w.properties.title);
    expect(titles[0]).toMatch(/per profile.*account and Region wide/);
    expect(titles[1]).toMatch(/per config.*trips, not current state/);
    expect(titles[2]).toMatch(/per guardrail/);
    expect(titles[3]).toMatch(/per config/);
  });

  it('scopes custom series to the stage', () => {
    expect(metricsText(widgets()[1])).toContain(`Stage=\\"${STAGE}\\"`);
  });
});
