import { z } from 'zod';

/** CloudWatch-documented metric units accepted by the platform. */
export const MetricUnitSchema = z.enum([
  'Count',
  'Count/Second',
  'Seconds',
  'Milliseconds',
  'Microseconds',
  'Bytes',
  'Kilobytes',
  'Megabytes',
  'Percent',
  'None',
]);

/**
 * Schema for a single custom metric data point.
 *
 * Limits follow CloudWatch: values must be finite with magnitude below 2^360,
 * at most 30 dimensions, dimension names up to 255 and values up to 1024 characters.
 */
export const MetricDatumSchema = z.object({
  metricName: z.string().min(1).max(255),
  value: z
    .number()
    .finite()
    .refine((v) => Math.abs(v) < 2 ** 360, 'value out of CloudWatch range'),
  unit: MetricUnitSchema.default('None'),
  timestamp: z.date().optional(),
  dimensions: z
    .record(z.string().min(1).max(255), z.string().min(1).max(1024))
    .refine((d) => Object.keys(d).length <= 30, 'at most 30 dimensions are allowed')
    .default({}),
});
