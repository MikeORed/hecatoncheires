import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { MetricDatumSchema } from './metric-datum.schema.js';
import { arbMetricDatum, arbInvalidMetricDatum } from '../test-generators/metric-datum.arb.js';
import { METRIC_NAMESPACE } from '../constants/metrics.js';

describe('MetricDatumSchema', () => {
  it('applies defaults for unit and dimensions', () => {
    const r = MetricDatumSchema.parse({ metricName: 'm', value: 1 });
    expect(r).toEqual({ metricName: 'm', value: 1, unit: 'None', dimensions: {} });
  });

  it('keeps timestamp when given', () => {
    const ts = new Date();
    expect(MetricDatumSchema.parse({ metricName: 'm', value: 1, timestamp: ts }).timestamp).toEqual(
      ts,
    );
  });

  it('rejects empty name and over-long name', () => {
    expect(MetricDatumSchema.safeParse({ metricName: '', value: 1 }).success).toBe(false);
    expect(MetricDatumSchema.safeParse({ metricName: 'a'.repeat(256), value: 1 }).success).toBe(
      false,
    );
  });

  it('rejects non-finite and out-of-range values', () => {
    for (const value of [NaN, Infinity, -Infinity, 1e300]) {
      expect(MetricDatumSchema.safeParse({ metricName: 'm', value }).success).toBe(false);
    }
  });

  it('enforces dimension count and length limits', () => {
    const dims = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${i}`, 'v']));
    expect(
      MetricDatumSchema.safeParse({ metricName: 'm', value: 1, dimensions: dims(30) }).success,
    ).toBe(true);
    expect(
      MetricDatumSchema.safeParse({ metricName: 'm', value: 1, dimensions: dims(31) }).success,
    ).toBe(false);
    expect(
      MetricDatumSchema.safeParse({
        metricName: 'm',
        value: 1,
        dimensions: { a: 'x'.repeat(1025) },
      }).success,
    ).toBe(false);
    expect(
      MetricDatumSchema.safeParse({
        metricName: 'm',
        value: 1,
        dimensions: { ['k'.repeat(256)]: 'x' },
      }).success,
    ).toBe(false);
    expect(
      MetricDatumSchema.safeParse({ metricName: 'm', value: 1, dimensions: { a: '' } }).success,
    ).toBe(false);
  });

  it('accepts generated valid data and rejects generated invalid data', () => {
    fc.assert(fc.property(arbMetricDatum, (d) => MetricDatumSchema.safeParse(d).success));
    fc.assert(fc.property(arbInvalidMetricDatum, (d) => !MetricDatumSchema.safeParse(d).success));
  });

  it('exposes the namespace constant', () => {
    expect(METRIC_NAMESPACE).toBe('Hecatoncheires');
  });
});
