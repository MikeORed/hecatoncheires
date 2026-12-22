import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { arbInvalidTelemetryConfig, arbTelemetryConfig } from '../test-generators/index.js';
import { EnrichedInvocationSchemaV1 } from './enriched-invocation.schema.js';
import {
  CANONICAL_NUMERIC_FIELDS,
  PROJECTION_DIMENSIONS,
  WHEN_FIELDS,
  parseTelemetryConfig,
  resolveSensitiveToolCatalog,
  resolveSinkPolicy,
} from './telemetry-config.schema.js';

/** Copy of packages/cdk/lib/config/telemetry-config.default.json from the design. */
const DEFAULT_CONFIG = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true, required: true },
    canonicalArchive: { enabled: false, required: false },
    metrics: { enabled: true, required: false },
  },
  metricProjections: [
    {
      metricName: 'GuardrailObservedCount',
      enabled: true,
      unit: 'Count',
      source: 'one',
      dimensions: ['configName', 'stage', 'profileEntityId'],
      when: { field: 'guardrail.outcome', equals: 'observed' },
    },
    {
      metricName: 'GuardrailBlockedCount',
      enabled: false,
      unit: 'Count',
      source: 'one',
      dimensions: ['configName', 'stage', 'profileEntityId'],
      when: { field: 'guardrail.outcome', equals: 'blocked' },
    },
    {
      metricName: 'InputTokens',
      enabled: false,
      unit: 'Count',
      source: 'inputTokens',
      dimensions: ['configName', 'stage'],
    },
    {
      metricName: 'OutputTokens',
      enabled: false,
      unit: 'Count',
      source: 'outputTokens',
      dimensions: ['configName', 'stage'],
    },
    {
      metricName: 'Invocations',
      enabled: false,
      unit: 'Count',
      source: 'one',
      dimensions: ['configName', 'stage'],
    },
    {
      metricName: 'ModelLatencyMs',
      enabled: false,
      unit: 'Milliseconds',
      source: 'latencyMs',
      dimensions: ['configName', 'stage'],
    },
    {
      metricName: 'ToolUseCount',
      enabled: false,
      unit: 'Count',
      source: 'toolUseCount',
      dimensions: ['configName', 'stage'],
    },
  ],
};

/** True when every segment resolves through nested zod object shapes. */
function hasFullPath(shape: Record<string, unknown>, segments: string[]): boolean {
  const [head, ...rest] = segments;
  const field = shape[head ?? ''] as { shape?: Record<string, unknown> } | undefined;
  if (field === undefined) return false;
  if (rest.length === 0) return true;
  return field.shape !== undefined && hasFullPath(field.shape, rest);
}

describe('telemetry config constants', () => {
  it('names only fields that exist in EnrichedInvocationSchemaV1.shape', () => {
    const shape = EnrichedInvocationSchemaV1.shape;
    for (const field of CANONICAL_NUMERIC_FIELDS) {
      expect(shape).toHaveProperty(field);
    }
    for (const { path } of Object.values(PROJECTION_DIMENSIONS)) {
      const [head] = path.split('.');
      expect(shape).toHaveProperty(head ?? '');
    }
    for (const field of WHEN_FIELDS) {
      expect(hasFullPath(shape, field.split('.')), field).toBe(true);
    }
  });
});

describe('parseTelemetryConfig', () => {
  it('accepts the default configuration from the design', () => {
    expect(parseTelemetryConfig(DEFAULT_CONFIG).status).toBe('ok');
  });

  it('rejects a string equals on a boolean when field and names the entry', () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const projection = config.metricProjections[3] as Record<string, unknown> | undefined;
    if (projection === undefined) throw new Error('fixture');
    projection['when'] = { field: 'bodyOverflowed', equals: 'true' };
    const result = parseTelemetryConfig(config);
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.issues.map((i) => i.path)).toContain('metricProjections[3].when');
    }
    projection['when'] = { field: 'bodyOverflowed', equals: true };
    expect(parseTelemetryConfig(config).status).toBe('ok');
  });

  it('names the dimension entry that is not in the allowlist', () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const projection = config.metricProjections[3];
    if (projection === undefined) throw new Error('fixture');
    projection.dimensions = ['stage', 'requestId'];
    const result = parseTelemetryConfig(config);
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.issues.map((i) => i.path)).toContain('metricProjections[3].dimensions[1]');
    }
  });

  it('rejects a projection without enabled', () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const { enabled: _enabled, ...rest } = config.metricProjections[2] ?? {};
    config.metricProjections[2] = rest as (typeof config.metricProjections)[number];
    const result = parseTelemetryConfig(config);
    expect(result.status).toBe('invalid');
  });

  it('accepts generated valid configs and reports the expected path for invalid ones', () => {
    fc.assert(
      fc.property(arbTelemetryConfig, (c) => parseTelemetryConfig(c).status === 'ok'),
      { numRuns: 50 },
    );
    fc.assert(
      fc.property(arbInvalidTelemetryConfig, ({ config, expectedPath }) => {
        const result = parseTelemetryConfig(config);
        return result.status === 'invalid' && result.issues.some((i) => i.path === expectedPath);
      }),
      { numRuns: 100 },
    );
  });
});

describe('resolveSinkPolicy', () => {
  it('defaults required to true for ops events and false for archive and metrics', () => {
    const result = parseTelemetryConfig({
      configVersion: 1,
      sinks: {
        opsEvents: { enabled: true },
        canonicalArchive: { enabled: true },
        metrics: { enabled: true },
      },
      metricProjections: [],
    });
    if (result.status !== 'ok') throw new Error('expected ok');
    const policy = resolveSinkPolicy(result.value);
    expect(policy.opsEvents.required).toBe(true);
    expect(policy.canonicalArchive.required).toBe(false);
    expect(policy.metrics.required).toBe(false);
  });

  it('keeps an explicit required value', () => {
    const result = parseTelemetryConfig({
      ...DEFAULT_CONFIG,
      sinks: { ...DEFAULT_CONFIG.sinks, opsEvents: { enabled: true, required: false } },
    });
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(resolveSinkPolicy(result.value).opsEvents.required).toBe(false);
  });
});

describe('sensitiveTools catalog', () => {
  const withTools = (sensitiveTools: unknown) => ({ ...DEFAULT_CONFIG, sensitiveTools });
  const issuePaths = (input: unknown): string[] => {
    const result = parseTelemetryConfig(input);
    if (result.status !== 'invalid') throw new Error('expected invalid');
    return result.issues.map((i) => i.path);
  };

  it('resolves an absent list to the empty catalog, at configVersion 1', () => {
    const result = parseTelemetryConfig(DEFAULT_CONFIG);
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(resolveSensitiveToolCatalog(result.value)).toEqual([]);
    expect(result.value.configVersion).toBe(1);
  });

  it('resolves an absent action to notify and keeps an explicit one', () => {
    const result = parseTelemetryConfig(
      withTools([{ pattern: 'a' }, { pattern: 'b*', action: 'trip' }]),
    );
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(resolveSensitiveToolCatalog(result.value)).toEqual([
      { pattern: 'a', action: 'notify' },
      { pattern: 'b*', action: 'trip' },
    ]);
  });

  it('names the path of each invalid entry shape', () => {
    expect(issuePaths(withTools([{ pattern: '' }]))).toContain('sensitiveTools[0].pattern');
    expect(issuePaths(withTools([{ pattern: 'x'.repeat(129) }]))).toContain(
      'sensitiveTools[0].pattern',
    );
    expect(issuePaths(withTools([{ pattern: 'ok' }, { pattern: ' pad' }]))).toContain(
      'sensitiveTools[1].pattern',
    );
    expect(issuePaths(withTools([{ pattern: 'pad ' }]))).toContain('sensitiveTools[0].pattern');
    expect(issuePaths(withTools([{ pattern: 'a', action: 'block' }]))).toContain(
      'sensitiveTools[0].action',
    );
    expect(issuePaths(withTools([{ pattern: 'a', extra: 1 }]))).toContain('sensitiveTools[0]');
    expect(issuePaths(withTools([{ pattern: 'a' }, { pattern: 'b' }, { pattern: 'a' }]))).toContain(
      'sensitiveTools[2]',
    );
  });

  it('accepts 50 entries and 128-character patterns, and rejects 51 entries', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => ({ pattern: `t${i}` }));
    expect(parseTelemetryConfig(withTools(fifty)).status).toBe('ok');
    expect(parseTelemetryConfig(withTools([{ pattern: 'x'.repeat(128) }])).status).toBe('ok');
    expect(parseTelemetryConfig(withTools([...fifty, { pattern: 'extra' }])).status).toBe(
      'invalid',
    );
  });

  it('makes the metrics sink required only when the catalog has a trip entry', () => {
    const policyOf = (input: unknown) => {
      const result = parseTelemetryConfig(input);
      if (result.status !== 'ok') throw new Error('expected ok');
      return resolveSinkPolicy(result.value);
    };
    const unset = (sensitiveTools: unknown) => ({
      ...withTools(sensitiveTools),
      sinks: { ...DEFAULT_CONFIG.sinks, metrics: { enabled: true } },
    });
    expect(policyOf(unset([{ pattern: 'a', action: 'trip' }])).metrics.required).toBe(true);
    expect(policyOf(unset([{ pattern: 'a' }])).metrics.required).toBe(false);
    expect(policyOf(unset(undefined)).metrics.required).toBe(false);
    const explicit = {
      ...withTools([{ pattern: 'a', action: 'trip' }]),
      sinks: { ...DEFAULT_CONFIG.sinks, metrics: { enabled: true, required: false } },
    };
    expect(policyOf(explicit).metrics.required).toBe(false);
    const absent = {
      ...withTools([{ pattern: 'a', action: 'trip' }]),
      sinks: { ...DEFAULT_CONFIG.sinks, metrics: { enabled: true } },
    };
    expect(policyOf(absent).metrics.required).toBe(true);
  });
});

describe('invocationStore sink entry', () => {
  const allOff = {
    opsEvents: { enabled: false },
    canonicalArchive: { enabled: false },
    metrics: { enabled: false },
  };

  it('resolves an absent entry to enabled and required', () => {
    const result = parseTelemetryConfig({ ...DEFAULT_CONFIG, sinks: allOff });
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(resolveSinkPolicy(result.value).invocationStore).toEqual({
      enabled: true,
      required: true,
    });
  });

  it('keeps an explicit entry, and rejects a config where every resolved sink is disabled', () => {
    const explicit = parseTelemetryConfig({
      ...DEFAULT_CONFIG,
      sinks: { ...allOff, invocationStore: { enabled: true, required: false } },
    });
    if (explicit.status !== 'ok') throw new Error('expected ok');
    expect(resolveSinkPolicy(explicit.value).invocationStore).toEqual({
      enabled: true,
      required: false,
    });
    const none = parseTelemetryConfig({
      ...DEFAULT_CONFIG,
      sinks: { ...allOff, invocationStore: { enabled: false } },
    });
    expect(none.status).toBe('invalid');
    if (none.status === 'invalid') {
      expect(none.issues.map((i) => i.message)).toContain('at least one sink must be enabled');
    }
  });

  it('parses an old document without the entry at configVersion 1', () => {
    const result = parseTelemetryConfig(DEFAULT_CONFIG);
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(result.value.configVersion).toBe(1);
    expect(result.value.sinks.invocationStore).toBeUndefined();
    expect(resolveSinkPolicy(result.value).invocationStore.enabled).toBe(true);
  });
});
