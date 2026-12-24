import { SHAPE_CATALOG, ValidationError } from '@hecaton/core';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { GRANT_EXPIRY_PRESETS, buildGrantShapeBody } from './request-builders.js';

const arbShape = fc.constantFrom(...SHAPE_CATALOG);
const arbPreset = fc.constantFrom(...GRANT_EXPIRY_PRESETS.map((p) => p.id));
const arbValue = fc.string({ minLength: 1, maxLength: 30 });

// Feature: operator-ui-local, Property 9: A grant body has exactly the API's fields
describe('Property 9: grant body', () => {
  it('has the API fields and the shape parameters only', () => {
    fc.assert(
      fc.property(
        arbShape,
        fc.uuid(),
        arbPreset,
        fc.array(arbValue, { minLength: 8, maxLength: 8 }),
        (shape, agentId, expiry, values) => {
          const parameters: Record<string, string> = {};
          shape.requiredParameters.forEach((k, i) => (parameters[k] = values[i]));
          const body = buildGrantShapeBody({
            agentId,
            shapeName: shape.shapeName,
            parameters,
            expiry,
            now: new Date(0),
          });
          const keys = Object.keys(body).sort().join(',');
          const expected =
            expiry === 'none'
              ? 'agentId,parameters,shapeName'
              : 'agentId,expiresAt,parameters,shapeName';
          return (
            keys === expected &&
            Object.keys(body.parameters).sort().join(',') ===
              [...shape.requiredParameters].sort().join(',') &&
            !('grantedBy' in body)
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  it('throws for a missing, empty or extra parameter and an unknown shape', () => {
    const throws = (fn: () => unknown): boolean => {
      try {
        fn();
        return false;
      } catch (e) {
        return e instanceof ValidationError;
      }
    };
    fc.assert(
      fc.property(arbShape, fc.uuid(), arbValue, (shape, agentId, v) => {
        const full: Record<string, string> = {};
        shape.requiredParameters.forEach((k) => (full[k] = v));
        const call = (shapeName: string, parameters: Record<string, string>) => () =>
          buildGrantShapeBody({ agentId, shapeName, parameters, expiry: 'none', now: new Date(0) });
        const checks = [
          throws(call(shape.shapeName, { ...full, zzExtra: v })),
          throws(call(`${shape.shapeName}-unknown`, full)),
        ];
        for (const k of shape.requiredParameters) {
          const { [k]: _gone, ...missing } = full;
          checks.push(throws(call(shape.shapeName, missing)));
          checks.push(throws(call(shape.shapeName, { ...full, [k]: '' })));
        }
        return checks.every(Boolean);
      }),
      { numRuns: 100 },
    );
  });
});
