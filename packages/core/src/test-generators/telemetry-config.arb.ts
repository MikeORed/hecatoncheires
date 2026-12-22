import fc from 'fast-check';

import { MetricUnitSchema } from '../schemas/metric-datum.schema.js';
import {
  CANONICAL_NUMERIC_FIELDS,
  PROJECTION_DIMENSIONS,
  WHEN_FIELDS,
  BOOLEAN_WHEN_FIELDS,
} from '../schemas/telemetry-config.schema.js';
import type { TelemetryConfig } from '../schemas/telemetry-config.schema.js';
import { arbSensitiveToolCatalog } from './sensitive-tool-catalog.arb.js';

const DIMENSION_NAMES = Object.keys(PROJECTION_DIMENSIONS) as Array<
  keyof typeof PROJECTION_DIMENSIONS
>;

const arbSink = fc.record(
  { enabled: fc.boolean(), required: fc.boolean() },
  { requiredKeys: ['enabled'] },
);

const STRING_WHEN_FIELDS = WHEN_FIELDS.filter((field) => !BOOLEAN_WHEN_FIELDS.has(field));
const BOOLEAN_FIELDS = WHEN_FIELDS.filter((field) => BOOLEAN_WHEN_FIELDS.has(field));

/** A `when` clause whose operand type matches its field: boolean fields test a boolean. */
const arbWhen = fc.oneof(
  fc.record({
    field: fc.constantFrom(...STRING_WHEN_FIELDS),
    equals: fc.string({ maxLength: 20 }),
  }),
  fc.record({
    field: fc.constantFrom(...STRING_WHEN_FIELDS),
    in: fc.array(fc.string({ maxLength: 20 }), { maxLength: 4 }),
  }),
  fc.record({ field: fc.constantFrom(...BOOLEAN_FIELDS), equals: fc.boolean() }),
);
/** Projection without a name; names are assigned by position so each (name, dimensions) is unique. */
const arbProjectionBody = fc.record(
  {
    enabled: fc.boolean(),
    unit: fc.constantFrom(...MetricUnitSchema.options),
    source: fc.constantFrom(...CANONICAL_NUMERIC_FIELDS, 'one' as const),
    dimensions: fc.uniqueArray(fc.constantFrom(...DIMENSION_NAMES), { maxLength: 5 }),
    when: arbWhen,
  },
  { requiredKeys: ['enabled', 'unit', 'source', 'dimensions'] },
);

const arbMetricNameBase = fc.constantFrom('Metric', 'Guardrail', 'Tokens', 'Latency', 'Tool');

function arbConfigWithProjections(minProjections: number, maxProjections: number) {
  return fc
    .record({
      sinks: fc
        .record({ opsEvents: arbSink, canonicalArchive: arbSink, metrics: arbSink })
        .filter((s) => s.opsEvents.enabled || s.canonicalArchive.enabled || s.metrics.enabled),
      metricProjections: fc.array(fc.tuple(arbMetricNameBase, arbProjectionBody), {
        minLength: minProjections,
        maxLength: maxProjections,
      }),
      sensitiveTools: fc.option(arbSensitiveToolCatalog, { nil: undefined }),
    })
    .map(({ sinks, metricProjections, sensitiveTools }): TelemetryConfig => ({
      configVersion: 1,
      sinks,
      metricProjections: metricProjections.map(([base, body], index) => ({
        ...body,
        metricName: `${base}${index}`,
      })),
      ...(sensitiveTools === undefined ? {} : { sensitiveTools }),
    }));
}

/** Arbitrary for valid Telemetry_Config values (0 to 20 projections, at least one sink enabled). */
export const arbTelemetryConfig = arbConfigWithProjections(0, 20);

/** An invalid config and the issue path that `parseTelemetryConfig` must report for it. */
export interface InvalidTelemetryConfigSample {
  readonly config: unknown;
  readonly expectedPath: string;
}

const arbNonEmptyConfig = arbConfigWithProjections(1, 20);

/**
 * Arbitrary for invalid Telemetry_Config values. Each sample carries the path of the offending
 * entry, which must appear among the reported issue paths (Requirements 30.5, 34.3, 34.4).
 */
export const arbInvalidTelemetryConfig: fc.Arbitrary<InvalidTelemetryConfigSample> = fc.oneof(
  // Every sink disabled.
  arbTelemetryConfig.map((c) => ({
    config: {
      ...c,
      sinks: {
        opsEvents: { enabled: false },
        canonicalArchive: { enabled: false },
        metrics: { enabled: false },
        invocationStore: { enabled: false },
      },
    },
    expectedPath: 'sinks',
  })),
  // More than 20 projections.
  fc.tuple(arbConfigWithProjections(20, 20), arbProjectionBody).map(([c, extra]) => ({
    config: {
      ...c,
      metricProjections: [...c.metricProjections, { ...extra, metricName: 'Extra' }],
    },
    expectedPath: 'metricProjections',
  })),
  // A projection with more than 5 dimensions.
  fc.tuple(arbNonEmptyConfig, fc.nat()).map(([c, n]) => {
    const i = n % c.metricProjections.length;
    return {
      config: mutateProjection(c, i, { dimensions: [...DIMENSION_NAMES] }),
      expectedPath: `metricProjections[${i}].dimensions`,
    };
  }),
  // A high-cardinality dimension.
  fc
    .tuple(
      arbNonEmptyConfig,
      fc.nat(),
      fc.constantFrom('requestId', 'invocationId', 'roleName', 'toolNames'),
    )
    .map(([c, n, bad]) => {
      const i = n % c.metricProjections.length;
      return {
        config: mutateProjection(c, i, { dimensions: [bad] }),
        expectedPath: `metricProjections[${i}].dimensions[0]`,
      };
    }),
  // A source that is not a numeric canonical field.
  fc
    .tuple(arbNonEmptyConfig, fc.nat(), fc.constantFrom('requestId', 'stage', 'toolNames', ''))
    .map(([c, n, bad]) => {
      const i = n % c.metricProjections.length;
      return {
        config: mutateProjection(c, i, { source: bad }),
        expectedPath: `metricProjections[${i}].source`,
      };
    }),
  // A when field that is not an allowed Enriched_Invocation field.
  fc
    .tuple(arbNonEmptyConfig, fc.nat(), fc.constantFrom('requestId', 'invocationId', 'nope'))
    .map(([c, n, bad]) => {
      const i = n % c.metricProjections.length;
      return {
        config: mutateProjection(c, i, { when: { field: bad, equals: 'x' } }),
        expectedPath: `metricProjections[${i}].when.field`,
      };
    }),
  // A projection without `enabled`.
  fc.tuple(arbNonEmptyConfig, fc.nat()).map(([c, n]) => {
    const i = n % c.metricProjections.length;
    return {
      config: mutateProjection(c, i, { enabled: undefined }),
      expectedPath: `metricProjections[${i}].enabled`,
    };
  }),
  // Two projections with the same name and dimension set (order of dimensions may differ).
  fc.tuple(arbNonEmptyConfig, fc.nat()).map(([c, n]) => {
    const i = n % c.metricProjections.length;
    const original = c.metricProjections[i];
    if (original === undefined) {
      throw new Error('generator invariant: projection exists');
    }
    return {
      config: {
        ...c,
        metricProjections: [
          ...c.metricProjections,
          { ...original, dimensions: [...original.dimensions].reverse() },
        ],
      },
      expectedPath: `metricProjections[${c.metricProjections.length}]`,
    };
  }),
);

function mutateProjection(
  config: TelemetryConfig,
  index: number,
  patch: Record<string, unknown>,
): unknown {
  return {
    ...config,
    metricProjections: config.metricProjections.map((p, i) =>
      i === index ? { ...p, ...patch } : p,
    ),
  };
}
