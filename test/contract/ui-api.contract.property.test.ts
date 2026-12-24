// Feature: operator-ui-local, Property 12: The UI and the API agree on every request and response
import {
  GrantShapeRequestSchema,
  QueryInvocationsRequestSchema,
  RevokeShapeRequestSchema,
  toGrantShapeResponse,
  toInvocationResponse,
  toPageResponse,
} from '@hecaton/api';
import { SHAPE_CATALOG, arbEnrichedInvocation, arbGrantRecord } from '@hecaton/core';
import {
  GRANT_EXPIRY_PRESETS,
  MAX_INVOCATION_WINDOW_MS,
  buildGrantShapeBody,
  buildInvocationWindowQuery,
  buildRevokeShapeBody,
  parseGrantResult,
  parseInvocation,
  parseInvocationPage,
} from '@hecaton/web';
import fc from 'fast-check';
import { describe, it } from 'vitest';

// The use-case always derives a grantId (toDomain); the generator leaves it optional.
const arbIssuedGrant = arbGrantRecord.map((g) => ({
  ...g,
  grantId: g.grantId ?? '0190a0b0-1111-7222-8333-444455556666',
}));
const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const arbDate = fc.date({
  min: new Date('2000-01-01'),
  max: new Date('2100-01-01'),
  noInvalidDate: true,
});

describe('Property 12: UI and API agree', () => {
  it('API schemas accept every builder output', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SHAPE_CATALOG),
        fc.uuid(),
        fc.constantFrom(...GRANT_EXPIRY_PRESETS.map((p) => p.id)),
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
        fc.stringMatching(/^[A-Za-z0-9]{1,16}$/),
        arbDate,
        arbDate,
        (shape, agentId, expiry, value, configName, grantId, a, b) => {
          const parameters: Record<string, string> = {};
          for (const key of shape.requiredParameters) parameters[key] = value;
          const grantBody = buildGrantShapeBody({
            agentId,
            shapeName: shape.shapeName,
            parameters,
            expiry,
            now: a,
          });
          // A window the builder accepts: 1 ms up to the API maximum after `a`.
          const span = 1 + (Math.abs(b.getTime()) % MAX_INVOCATION_WINDOW_MS);
          const query = buildInvocationWindowQuery({
            configName,
            from: a,
            to: new Date(a.getTime() + span),
          });
          return (
            GrantShapeRequestSchema.safeParse(grantBody).success &&
            RevokeShapeRequestSchema.safeParse(buildRevokeShapeBody(agentId, grantId)).success &&
            QueryInvocationsRequestSchema.safeParse(query).success
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  it('web parsers accept every mapped response', () => {
    fc.assert(
      fc.property(
        arbIssuedGrant,
        fc.uuid(),
        arbEnrichedInvocation,
        (grant, agentId, invocation) => {
          return (
            parseGrantResult(roundTrip(toGrantShapeResponse(grant, agentId))).ok &&
            parseInvocation(roundTrip(toInvocationResponse(invocation))).ok &&
            parseInvocationPage(roundTrip(toPageResponse({ records: [invocation] }))).ok
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
