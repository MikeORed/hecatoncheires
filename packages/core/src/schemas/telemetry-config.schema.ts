import { z } from 'zod';

import {
  DEFAULT_TOOL_ACTION,
  SENSITIVE_TOOL_LIMITS,
  TOOL_ACTIONS,
} from '../constants/telemetry.js';
import type { ToolAction } from '../constants/telemetry.js';
import { formatPath } from './format-zod-issues.js';
import { MetricUnitSchema } from './metric-datum.schema.js';

/**
 * Numeric Enriched_Invocation fields that a Metric_Projection may use as its `source`
 * (Requirement 34.3). A unit test checks that each name exists in `EnrichedInvocationSchemaV1.shape`.
 */
export const CANONICAL_NUMERIC_FIELDS = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadInputTokens',
  'cacheWriteInputTokens',
  'latencyMs',
  'toolUseCount',
  'tripToolCount',
] as const;

/**
 * Allowlist of metric dimensions (Requirement 34.3): config name -> Enriched_Invocation path and
 * the PascalCase CloudWatch dimension name (Requirement 34.10). High-cardinality fields are absent.
 * A null or empty field value is published as the dimension value `none`, so the dimension set of
 * a projection stays constant (see `projectMetrics`).
 */
export const PROJECTION_DIMENSIONS = {
  configName: { path: 'configName', cwName: 'ConfigName' },
  stage: { path: 'stage', cwName: 'Stage' },
  profileEntityId: { path: 'profileEntityId', cwName: 'ProfileEntityId' },
  foundationModelId: { path: 'foundationModelId', cwName: 'FoundationModelId' },
  stopReason: { path: 'stopReason', cwName: 'StopReason' },
  guardrailOutcome: { path: 'guardrail.outcome', cwName: 'GuardrailOutcome' },
} as const;

export type ProjectionDimensionName = keyof typeof PROJECTION_DIMENSIONS;

const DIMENSION_NAMES = [
  'configName',
  'stage',
  'profileEntityId',
  'foundationModelId',
  'stopReason',
  'guardrailOutcome',
] as const satisfies readonly ProjectionDimensionName[];

/** Scalar Enriched_Invocation paths that a `when` clause may test (Requirement 34.3). */
export const WHEN_FIELDS = [
  'stage',
  'configName',
  'profileEntityId',
  'foundationModelId',
  'stopReason',
  'operation',
  'region',
  'inferenceRegion',
  'accountId',
  'guardrail.outcome',
  'toolNamesTruncated',
  'bodyOverflowed',
] as const;

/** when fields that hold a boolean: they take a boolean equals and no in. */
export const BOOLEAN_WHEN_FIELDS: ReadonlySet<string> = new Set([
  'toolNamesTruncated',
  'bodyOverflowed',
]);

const SinkEntrySchema = z.object({ enabled: z.boolean(), required: z.boolean().optional() });

const WhenClauseSchema = z
  .object({
    field: z.enum(WHEN_FIELDS),
    equals: z.union([z.string(), z.boolean()]).optional(),
    in: z.array(z.string()).optional(),
  })
  .refine((w) => (w.equals === undefined) !== (w.in === undefined), 'exactly one of equals or in')
  .refine(
    (w) =>
      BOOLEAN_WHEN_FIELDS.has(w.field)
        ? w.in === undefined && typeof w.equals === 'boolean'
        : typeof w.equals !== 'boolean',
    'boolean fields take a boolean equals; other fields take a string equals or in',
  );

/** One metric projection. Disabled projections are validated but never emit. */
export const MetricProjectionSchema = z.object({
  metricName: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/),
  enabled: z.boolean(),
  unit: MetricUnitSchema,
  source: z.union([z.enum(CANONICAL_NUMERIC_FIELDS), z.literal('one')]),
  dimensions: z.array(z.enum(DIMENSION_NAMES)).max(5),
  when: WhenClauseSchema.optional(),
});

const SinksSchema = z.object({
  opsEvents: SinkEntrySchema,
  canonicalArchive: SinkEntrySchema,
  metrics: SinkEntrySchema,
  /** Optional so documents written before the invocation store still parse. Absent means enabled and required. */
  invocationStore: SinkEntrySchema.optional(),
});

export interface ResolvedSinkSetting {
  readonly enabled: boolean;
  readonly required: boolean;
}

export interface ResolvedSinkPolicy {
  readonly opsEvents: ResolvedSinkSetting;
  readonly canonicalArchive: ResolvedSinkSetting;
  readonly metrics: ResolvedSinkSetting;
  readonly invocationStore: ResolvedSinkSetting;
}

/**
 * One Sensitive_Tool_Catalog entry. `pattern` is an exact tool name, or uses `*` as the only
 * wildcard. `action` defaults to `notify`.
 */
export const SensitiveToolEntrySchema = z
  .object({
    pattern: z
      .string()
      .min(1)
      .max(SENSITIVE_TOOL_LIMITS.maxPatternLength)
      .refine((p) => p === p.trim(), 'pattern must not have leading or trailing whitespace'),
    action: z.enum(TOOL_ACTIONS).optional(),
  })
  .strict();

export type SensitiveToolEntry = z.infer<typeof SensitiveToolEntrySchema>;

export interface ResolvedCatalogEntry {
  readonly pattern: string;
  readonly action: ToolAction;
}

type SensitiveToolsInput = { readonly sensitiveTools?: readonly SensitiveToolEntry[] | undefined };

/** The catalog with `action` filled in. An absent list resolves to the empty catalog. */
export function resolveSensitiveToolCatalog(
  config: SensitiveToolsInput,
): readonly ResolvedCatalogEntry[] {
  return (config.sensitiveTools ?? []).map((entry) => ({
    pattern: entry.pattern,
    action: entry.action ?? DEFAULT_TOOL_ACTION,
  }));
}

function resolveSinks(
  sinks: z.infer<typeof SinksSchema>,
  catalog: readonly ResolvedCatalogEntry[] = [],
): ResolvedSinkPolicy {
  const { opsEvents, canonicalArchive, metrics, invocationStore } = sinks;
  const hasTrip = catalog.some((entry) => entry.action === 'trip');
  return {
    opsEvents: { enabled: opsEvents.enabled, required: opsEvents.required ?? true },
    canonicalArchive: {
      enabled: canonicalArchive.enabled,
      required: canonicalArchive.required ?? false,
    },
    metrics: { enabled: metrics.enabled, required: metrics.required ?? hasTrip },
    invocationStore: {
      enabled: invocationStore?.enabled ?? true,
      required: invocationStore?.required ?? true,
    },
  };
}

export const TelemetryConfigSchema = z
  .object({
    configVersion: z.literal(1),
    sinks: SinksSchema,
    metricProjections: z.array(MetricProjectionSchema).max(20),
    sensitiveTools: z
      .array(SensitiveToolEntrySchema)
      .max(SENSITIVE_TOOL_LIMITS.maxEntries)
      .optional(),
  })
  .superRefine((config, ctx) => {
    const seenPatterns = new Map<string, number>();
    (config.sensitiveTools ?? []).forEach((entry, index) => {
      const first = seenPatterns.get(entry.pattern);
      if (first === undefined) {
        seenPatterns.set(entry.pattern, index);
        return;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sensitiveTools', index],
        message: `duplicate pattern, same as sensitiveTools[${first}]`,
      });
    });
    const resolved = resolveSinks(config.sinks);
    if (!Object.values(resolved).some((sink) => sink.enabled)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sinks'],
        message: 'at least one sink must be enabled',
      });
    }
    const seen = new Map<string, number>();
    config.metricProjections.forEach((projection, index) => {
      const key = `${projection.metricName}|${[...projection.dimensions].sort().join(',')}`;
      const first = seen.get(key);
      if (first === undefined) {
        seen.set(key, index);
        return;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['metricProjections', index],
        message: `duplicate metricName and dimension set, same as metricProjections[${first}]`,
      });
    });
  });

export type MetricProjection = z.infer<typeof MetricProjectionSchema>;
export type TelemetryConfig = z.infer<typeof TelemetryConfigSchema>;

export interface TelemetryConfigIssue {
  /** Path of the offending entry, for example `metricProjections[3].dimensions[1]`. */
  readonly path: string;
  readonly message: string;
}

export type TelemetryConfigParseResult =
  | { status: 'ok'; value: TelemetryConfig }
  | { status: 'invalid'; issues: readonly TelemetryConfigIssue[] };

/** Validates an untrusted Telemetry_Config. Every issue path names the offending entry. */
export function parseTelemetryConfig(input: unknown): TelemetryConfigParseResult {
  const parsed = TelemetryConfigSchema.safeParse(input);
  if (parsed.success) {
    return { status: 'ok', value: parsed.data };
  }
  return {
    status: 'invalid',
    issues: parsed.error.issues.map((issue) => ({
      path: formatPath(issue.path),
      message: issue.message,
    })),
  };
}

/**
 * Applies the default `required` values: true for ops events, false for archive and metrics
 * (Requirement 30.8). An absent `invocationStore` entry resolves to enabled and required (Requirement 4.2).
 */
export function resolveSinkPolicy(config: TelemetryConfig): ResolvedSinkPolicy {
  return resolveSinks(config.sinks, resolveSensitiveToolCatalog(config));
}
