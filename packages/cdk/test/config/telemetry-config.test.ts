import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { EnvVar, NamingGenerator } from '@hecaton/core';
import {
  assertAlarmProjections,
  assertDetectionConfig,
  loadTelemetryConfig,
} from '../../lib/config/telemetry-config.js';
import { SharedInfraStack } from '../../lib/stacks/shared-infra.stack.js';

// Validates: Requirements 34.7, 34.8, 34.9
const defaultDocument = JSON.parse(
  readFileSync(new URL('../../lib/config/telemetry-config.default.json', import.meta.url), 'utf8'),
) as { metricProjections: Array<{ metricName: string; enabled: boolean }> };

function withObservedCountDisabled(): string {
  const copy = structuredClone(defaultDocument);
  for (const p of copy.metricProjections) {
    if (p.metricName === 'GuardrailObservedCount') p.enabled = false;
  }
  return JSON.stringify(copy);
}

describe('loadTelemetryConfig', () => {
  it('falls back to the default file when no context value is given', () => {
    const loaded = loadTelemetryConfig(undefined);
    expect(loaded.value.configVersion).toBe(1);
    expect(JSON.parse(loaded.json)).toEqual(loaded.value);
  });

  it('accepts a JSON string context value', () => {
    expect(loadTelemetryConfig(JSON.stringify(defaultDocument)).value.configVersion).toBe(1);
  });

  it('fails naming the offending entry for an invalid config', () => {
    const bad = structuredClone(defaultDocument);
    bad.metricProjections[1] = { ...bad.metricProjections[1], metricName: 42 } as never;
    expect(() => loadTelemetryConfig(bad)).toThrow(/metricProjections\[1\]/);
  });

  it('fails on a value that is not JSON', () => {
    expect(() => loadTelemetryConfig('{nope')).toThrow(/Invalid Telemetry_Config/);
  });

  it('reads a string that does not start with { as a file path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'telemetry-config-'));
    try {
      const file = join(dir, 'config.json');
      writeFileSync(file, JSON.stringify(defaultDocument));
      expect(loadTelemetryConfig(file).value.configVersion).toBe(1);
      expect(loadTelemetryConfig(`  ${file}  `).value.configVersion).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails naming the path when the file cannot be read', () => {
    const missing = join(tmpdir(), 'telemetry-config-does-not-exist', 'nope.json');
    expect(() => loadTelemetryConfig(missing)).toThrow(/Invalid Telemetry_Config/);
    expect(() => loadTelemetryConfig(missing)).toThrow(/nope\.json/);
  });
});

describe('assertAlarmProjections', () => {
  const alarm = new NamingGenerator('dev').perProfileAlarmNames('sre', 'default').observation;

  it('passes with the default config', () => {
    expect(() => assertAlarmProjections(loadTelemetryConfig().value, [alarm])).not.toThrow();
  });

  it('skips the check when no agent stack exists', () => {
    const config = loadTelemetryConfig(withObservedCountDisabled()).value;
    expect(() => assertAlarmProjections(config, [])).not.toThrow();
  });

  it('fails naming the observation alarm when GuardrailObservedCount is disabled', () => {
    const config = loadTelemetryConfig(withObservedCountDisabled()).value;
    expect(() => assertAlarmProjections(config, [alarm])).toThrow(alarm);
  });
});

describe('assertDetectionConfig', () => {
  const speedAlarm = new NamingGenerator('dev').speedAlarmName('sre');

  function withInvocationsDisabled(): string {
    const copy = structuredClone(defaultDocument);
    for (const p of copy.metricProjections) {
      if (p.metricName === 'Invocations') p.enabled = false;
    }
    return JSON.stringify(copy);
  }

  it('passes with the default config', () => {
    expect(() => assertDetectionConfig(loadTelemetryConfig().value, ['sre'], 'dev')).not.toThrow();
  });

  it('skips the check when no agent stack exists', () => {
    const config = loadTelemetryConfig(withInvocationsDisabled()).value;
    expect(() => assertDetectionConfig(config, [], 'dev')).not.toThrow();
  });

  it('fails naming each speed alarm when Invocations is disabled', () => {
    const config = loadTelemetryConfig(withInvocationsDisabled()).value;
    const other = new NamingGenerator('dev').speedAlarmName('ops');
    expect(() => assertDetectionConfig(config, ['sre', 'ops'], 'dev')).toThrow(speedAlarm);
    expect(() => assertDetectionConfig(config, ['sre', 'ops'], 'dev')).toThrow(other);
  });

  interface EditableDoc {
    sinks: Record<string, unknown>;
    metricProjections: Array<{ metricName: string; enabled: boolean }>;
    sensitiveTools?: unknown;
  }

  function edited(edit: (doc: EditableDoc) => void): string {
    const copy = structuredClone(defaultDocument) as unknown as EditableDoc;
    copy.sensitiveTools = [{ pattern: 'delete_*', action: 'trip' }];
    copy.sinks.metrics = { enabled: true };
    edit(copy);
    return JSON.stringify(copy);
  }

  it('fails naming the tool alarm when TripToolUseCount is disabled', () => {
    const config = loadTelemetryConfig(
      JSON.stringify({
        ...defaultDocument,
        metricProjections: defaultDocument.metricProjections.map((p) =>
          p.metricName === 'TripToolUseCount' ? { ...p, enabled: false } : p,
        ),
      }),
    ).value;
    const toolAlarm = new NamingGenerator('dev').toolAlarmName('sre');
    expect(() => assertDetectionConfig(config, ['sre'], 'dev')).toThrow(toolAlarm);
  });

  it('passes a trip entry with the metrics sink enabled and not required: false', () => {
    const config = loadTelemetryConfig(edited(() => undefined)).value;
    expect(() => assertDetectionConfig(config, ['sre'], 'dev')).not.toThrow();
  });

  it('fails the default config with a trip entry, naming the entry and metrics.required', () => {
    const config = loadTelemetryConfig(
      JSON.stringify({
        ...defaultDocument,
        sensitiveTools: [{ pattern: 'delete_*', action: 'trip' }],
      }),
    ).value;
    const run = () => assertDetectionConfig(config, ['sre'], 'dev');
    expect(run).toThrow(/sensitiveTools\[0\]/);
    expect(run).toThrow(/sinks\.metrics\.required/);
  });

  it('fails a trip entry when the metrics sink is disabled', () => {
    const config = loadTelemetryConfig(
      edited((d) => {
        d.sinks.metrics = { enabled: false };
      }),
    ).value;
    expect(() => assertDetectionConfig(config, [], 'dev')).toThrow(/sinks\.metrics\.enabled/);
  });

  it('fails a trip entry when the TripToolUseCount projection is disabled', () => {
    const config = loadTelemetryConfig(
      edited((d) => {
        for (const p of d.metricProjections) {
          if (p.metricName === 'TripToolUseCount') p.enabled = false;
        }
      }),
    ).value;
    expect(() => assertDetectionConfig(config, [], 'dev')).toThrow(
      /sensitiveTools\[0\].*TripToolUseCount/,
    );
  });

  it('ignores notify entries for the trip rules', () => {
    const config = loadTelemetryConfig(
      JSON.stringify({ ...defaultDocument, sensitiveTools: [{ pattern: 'x' }] }),
    ).value;
    expect(() => assertDetectionConfig(config, ['sre'], 'dev')).not.toThrow();
  });
});

describe('SharedInfraStack Enrichment_Lambda environment', () => {
  const naming = new NamingGenerator('test');

  it('passes STAGE, registry table, bus ARN, and the config, without the archive bucket', () => {
    const loaded = loadTelemetryConfig();
    const stack = new SharedInfraStack(new App(), 'EnvStack', {
      stage: 'test',
      telemetryConfig: loaded,
    });
    const fn = Object.values(
      Template.fromStack(stack).findResources('AWS::Lambda::Function', {
        Properties: { FunctionName: naming.enrichmentLambdaName() },
      }),
    )[0];
    const vars = fn.Properties.Environment.Variables as Record<string, unknown>;
    expect(vars[EnvVar.STAGE]).toBe('test');
    expect(vars[EnvVar.TELEMETRY_CONFIG]).toBe(loaded.json);
    expect(vars[EnvVar.AGENT_REGISTRY_TABLE_NAME]).toBeDefined();
    expect(vars[EnvVar.OPS_BUS_ARN]).toBeDefined();
    expect(vars[EnvVar.ARCHIVE_BUCKET_NAME]).toBeUndefined();
  });

  it('adds ARCHIVE_BUCKET_NAME only when the canonical archive is enabled', () => {
    const doc = structuredClone(defaultDocument) as Record<string, unknown>;
    doc.sinks = {
      opsEvents: { enabled: true, required: true },
      canonicalArchive: { enabled: true, required: false },
      metrics: { enabled: true, required: false },
    };
    const stack = new SharedInfraStack(new App(), 'ArchiveStack', {
      stage: 'test',
      telemetryConfig: loadTelemetryConfig(doc),
    });
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: naming.enrichmentLambdaName(),
      Environment: {
        Variables: Match.objectLike({ [EnvVar.ARCHIVE_BUCKET_NAME]: Match.anyValue() }),
      },
    });
  });
});
