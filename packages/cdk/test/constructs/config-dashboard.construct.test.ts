import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { Template } from 'aws-cdk-lib/assertions';
import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  METRIC_NAMESPACE,
  NamingGenerator,
  STATE_METRICS,
} from '@hecaton/core';
import { ConfigDashboard } from '../../lib/constructs/config-dashboard.construct.js';

// Validates: Requirements 1.3, 2.1-2.6, 4.1-4.6, 5.4

const STAGE = 'test';
const CONFIG = 'sre-ops';
const naming = new NamingGenerator(STAGE);

interface Widget {
  type: string;
  x: number;
  y: number;
  height: number;
  properties: {
    title?: string;
    markdown?: string;
    metrics?: unknown[][];
    alarms?: unknown[];
    period?: number;
    yAxis?: { left?: { min?: number; max?: number } };
  };
}

function build(entityIds: string[]): { template: Template; widgets: Widget[] } {
  const stack = new Stack(new App(), 'TestStack');
  const mkAlarm = (id: string): cloudwatch.Alarm =>
    new cloudwatch.Alarm(stack, id, {
      alarmName: `alarm-${id}`,
      metric: new cloudwatch.Metric({ namespace: 'X', metricName: id }),
      threshold: 1,
      evaluationPeriods: 1,
    });
  const perProfileAlarms = entityIds.map((_, i) => ({
    label: `p${i}`,
    tokenAlarm: mkAlarm(`Token${i}`),
    blockAlarm: mkAlarm(`Block${i}`),
    observationAlarm: mkAlarm(`Obs${i}`),
  }));
  const speedAlarm = mkAlarm('Speed');
  const toolAlarm = mkAlarm('Tool');
  const compositeAlarm = new cloudwatch.CompositeAlarm(stack, 'Composite', {
    alarmRule: cloudwatch.AlarmRule.anyOf(speedAlarm, toolAlarm),
  });
  new ConfigDashboard(stack, 'ConfigDashboard', {
    stage: STAGE,
    configName: CONFIG,
    profiles: entityIds.map((entityId, i) => ({ label: `p${i}`, entityId })),
    alarms: { perProfileAlarms, speedAlarm, toolAlarm, compositeAlarm },
  });
  const template = Template.fromStack(stack);
  const resources = Object.values(template.findResources('AWS::CloudWatch::Dashboard'));
  expect(resources).toHaveLength(1);
  const body = resources[0].Properties.DashboardBody as { 'Fn::Join': [string, unknown[]] };
  const text = body['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'REF')).join('');
  return { template, widgets: (JSON.parse(text) as { widgets: Widget[] }).widgets };
}

const one = build(['profile-a']);
const two = build(['profile-a', 'profile-b']);

const byTitle = (widgets: Widget[], re: RegExp): Widget => {
  const found = widgets.find((w) => re.test(w.properties.title ?? ''));
  if (!found) throw new Error(`no widget titled ${re}`);
  return found;
};
const text = (w: Widget): string => JSON.stringify(w.properties.metrics);

describe('ConfigDashboard', () => {
  it('is named by the NamingGenerator', () => {
    one.template.hasResourceProperties('AWS::CloudWatch::Dashboard', {
      DashboardName: naming.configDashboardName(CONFIG),
    });
  });

  it('creates one dashboard and no IAM role, Lambda or API resource', () => {
    const types = Object.values(one.template.toJSON().Resources as Record<string, { Type: string }>)
      .map((r) => r.Type)
      .filter((t) => !t.startsWith('AWS::CloudWatch::'));
    expect(types).toEqual([]);
    one.template.resourceCountIs('AWS::CloudWatch::Dashboard', 1);
  });

  it('gives every platform-namespace series the ConfigName and Stage of the config', () => {
    let seen = 0;
    for (const w of two.widgets) {
      for (const m of w.properties.metrics ?? []) {
        if (m[0] !== METRIC_NAMESPACE) continue;
        seen += 1;
        const flat = m.filter((p) => typeof p === 'string');
        expect(flat).toContain('ConfigName');
        expect(flat).toContain(CONFIG);
        expect(flat).toContain('Stage');
        expect(flat).toContain(STAGE);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(5);
  });

  it('graphs ActiveGrantCount, BreakerTripCount and BreakerState', () => {
    expect(text(byTitle(one.widgets, /^Active grants/))).toContain(STATE_METRICS.activeGrantCount);
    expect(text(byTitle(one.widgets, /Breaker trips/))).toContain(STATE_METRICS.breakerTripCount);
    expect(text(byTitle(one.widgets, /^Breaker state/))).toContain(STATE_METRICS.breakerState);
  });

  it('carries the breaker gauge forward with FILL and fixes the y axis to 0..1', () => {
    const w = byTitle(one.widgets, /^Breaker state/);
    expect(text(w)).toContain('FILL(m1, REPEAT)');
    expect(w.properties.yAxis?.left).toMatchObject({ min: 0, max: 1 });
  });

  it('uses 60 s points with Maximum for the breaker state series only', () => {
    const w = byTitle(one.widgets, /^Breaker state/);
    expect(w.properties.period).toBe(60);
    expect(text(w)).toContain('"period":60');
    expect(text(w)).toContain('Maximum');
    for (const title of [/Breaker trips/, /^Active grants/]) {
      expect(byTitle(one.widgets, title).properties.period).toBeUndefined();
      expect(text(byTitle(one.widgets, title))).not.toContain('"period":60');
    }
  });

  it('has one input and one output token series per binding with the entity ID as ModelId', () => {
    const w = byTitle(two.widgets, /^Token usage/);
    const metrics = w.properties.metrics ?? [];
    expect(metrics).toHaveLength(4);
    for (const id of ['profile-a', 'profile-b']) {
      for (const name of [
        BEDROCK_METRICS.runtime.inputTokens,
        BEDROCK_METRICS.runtime.outputTokens,
      ]) {
        expect(
          metrics.some(
            (m) =>
              m[0] === BEDROCK_METRICS.runtime.namespace &&
              m[1] === name &&
              m[2] === BEDROCK_METRICS.runtime.modelDimension &&
              m[3] === id,
          ),
        ).toBe(true);
      }
    }
  });

  it('has one GuardrailObservedCount series per profile', () => {
    const w = byTitle(two.widgets, /^Guardrail observations/);
    const metrics = w.properties.metrics ?? [];
    expect(metrics).toHaveLength(2);
    for (const m of metrics) expect(m[1]).toBe(ALARM_METRICS.observation.metricName);
  });

  it('uses no SEARCH expression and no native guardrail namespace series', () => {
    const all = JSON.stringify(two.widgets);
    expect(all).not.toContain('SEARCH');
    expect(all).not.toContain(BEDROCK_METRICS.guardrails.namespace);
  });

  it('lists composite, speed, tool and three alarms per binding (6 for one, 9 for two)', () => {
    expect(byTitle(one.widgets, /^Alarms$/).properties.alarms).toHaveLength(6);
    expect(byTitle(two.widgets, /^Alarms$/).properties.alarms).toHaveLength(9);
  });

  it('titles the widgets with short names', () => {
    const titles = one.widgets.map((w) => w.properties.title);
    expect(titles).toEqual(
      expect.arrayContaining([
        'Breaker state',
        'Alarms',
        'Breaker trips',
        'Active grants',
        'Token usage by model binding',
        'Guardrail observations by profile',
      ]),
    );
  });

  it('puts the gauge and alarm widgets in row 0 and a text widget in row 1', () => {
    expect(byTitle(one.widgets, /^Breaker state/).y).toBe(0);
    expect(byTitle(one.widgets, /^Alarms$/).y).toBe(0);
    expect(byTitle(one.widgets, /^Alarms$/).height).toBe(
      byTitle(one.widgets, /^Breaker state/).height,
    );
    const note = one.widgets.find((w) => w.type === 'text');
    expect(note?.y).toBeGreaterThan(0);
    expect(note?.properties.markdown).toMatch(/only when the breaker trips or is re-armed/);
    expect(note?.properties.markdown).toMatch(/alarm state, which can differ from breaker state/);
    expect(note?.properties.markdown).toMatch(/counts trips, not the current state/);
    expect(note?.properties.markdown).toMatch(/detect-only/);
    expect(note?.properties.markdown).toMatch(/1-minute points/);
    expect(note?.properties.markdown).toContain('GET /breakers');
  });
});
