import fc from 'fast-check';
import { MetricUnitSchema } from '../schemas/metric-datum.schema.js';

const arbDimensions = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 20 }),
  fc.string({ minLength: 1, maxLength: 40 }),
  { maxKeys: 30 },
);

const arbUnit = fc.constantFrom(...MetricUnitSchema.options);

/** Arbitrary for valid MetricDatumInput values (unit, timestamp, dimensions may be absent). */
export const arbMetricDatum = fc.record(
  {
    metricName: fc.string({ minLength: 1, maxLength: 60 }),
    value: fc.double({ min: -1e12, max: 1e12, noNaN: true }),
    unit: arbUnit,
    timestamp: fc.date({ noInvalidDate: true }),
    dimensions: arbDimensions,
  },
  { requiredKeys: ['metricName', 'value'] },
);

/** Arbitrary producing invalid metric data: bad value, empty name, or too many dimensions. */
export const arbInvalidMetricDatum = fc.oneof(
  fc.record({
    metricName: fc.string({ minLength: 1, maxLength: 60 }),
    value: fc.constantFrom(NaN, Infinity, -Infinity, 1e300, -1e300),
  }),
  fc.record({
    metricName: fc.constant(''),
    value: fc.double({ min: -1e6, max: 1e6, noNaN: true }),
  }),
  fc.record({
    metricName: fc.string({ minLength: 1, maxLength: 60 }),
    value: fc.double({ min: -1e6, max: 1e6, noNaN: true }),
    dimensions: fc
      .integer({ min: 31, max: 40 })
      .map((n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${i}`, 'v']))),
  }),
);
