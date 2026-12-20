import fc from 'fast-check';

import { SHAPE_CATALOG } from '../config/index.js';
import type { GrantRecord } from '../types/index.js';
import { arbConfigName, arbInvalidConfigName } from './agent-configuration.arb.js';

/**
 * Arbitrary for a valid UUIDv7 string.
 * Format: 8-4-4-4-12 hex with version nibble 7 and variant 10xx.
 */
export const arbUuidV7 = fc
  .tuple(
    fc.hexaString({ minLength: 8, maxLength: 8 }),
    fc.hexaString({ minLength: 4, maxLength: 4 }),
    fc.hexaString({ minLength: 3, maxLength: 3 }),
    fc.constantFrom('8', '9', 'a', 'b'),
    fc.hexaString({ minLength: 3, maxLength: 3 }),
    fc.hexaString({ minLength: 12, maxLength: 12 }),
  )
  .map(([p1, p2, p3, variant, p4, p5]) => `${p1}-${p2}-7${p3}-${variant}${p4}-${p5}`);

/**
 * Arbitrary for an ISO 8601 datetime string within a reasonable range.
 */
export const arbIsoDatetime = fc
  .date({
    min: new Date('2020-01-01T00:00:00Z'),
    max: new Date('2030-12-31T23:59:59Z'),
  })
  .map((d) => d.toISOString());

/**
 * Arbitrary for a valid GrantRecord conforming to GrantRecordSchema.
 */
export const arbGrantRecord = fc
  .tuple(
    arbConfigName,
    fc.string({ minLength: 1, maxLength: 80 }),
    fc.dictionary(
      fc.string({ minLength: 1, maxLength: 30 }),
      fc.string({ minLength: 1, maxLength: 100 }),
      { minKeys: 0, maxKeys: 5 },
    ),
    arbIsoDatetime,
    fc.string({ minLength: 1, maxLength: 80 }),
    fc.option(arbIsoDatetime, { nil: undefined }),
    fc.option(arbUuidV7, { nil: undefined }),
  )
  .map(([configName, shapeName, parameters, grantedAt, grantedBy, expiresAt, grantId]) => ({
    ...(grantId !== undefined ? { grantId } : {}),
    configName,
    shapeName,
    parameters,
    grantedAt,
    grantedBy,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  }));

/**
 * Arbitrary producing an invalid GrantRecord (invalid configName).
 */
export const arbInvalidGrantRecord = fc
  .tuple(
    arbInvalidConfigName,
    fc.string({ minLength: 1, maxLength: 80 }),
    fc.dictionary(
      fc.string({ minLength: 1, maxLength: 30 }),
      fc.string({ minLength: 1, maxLength: 100 }),
      { minKeys: 0, maxKeys: 5 },
    ),
    arbIsoDatetime,
    fc.string({ minLength: 1, maxLength: 80 }),
  )
  .map(([configName, shapeName, parameters, grantedAt, grantedBy]) => ({
    configName,
    shapeName,
    parameters,
    grantedAt,
    grantedBy,
  }));

/**
 * A parameter key that no SHAPE_CATALOG shape reads. The grant API accepts parameters a shape does
 * not read (`validateGrant` checks only the required ones), so two rows of one shape can have
 * different Grant_Identities and still resolve to equal statements.
 */
const UNREAD_PARAMETER_KEY = 'note';

/** Largest gap between a generated `grantedAt` and its `expiresAt`: 30 days. */
const MAX_EXPIRY_OFFSET_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Arbitrary for a parameter value. Half of the values come from a two-value pool, so identities of
 * one shape often share parameter values; the rest are arbitrary strings.
 */
const arbParameterValue = fc.oneof(
  fc.constantFrom('alpha', 'beta'),
  fc.string({ minLength: 1, maxLength: 40 }),
);

/**
 * Arbitrary for the shapeName and parameters of one Grant_Identity on a SHAPE_CATALOG shape: a
 * value for every required parameter and, half of the time, one parameter the shape does not read.
 */
const arbCatalogIdentity = fc.constantFrom(...SHAPE_CATALOG).chain((template) =>
  fc
    .tuple(
      fc.record(
        Object.fromEntries(
          template.requiredParameters.map((name) => [name, arbParameterValue] as const),
        ),
      ),
      // Weights 1 (nil) to freq (value), so freq 1 omits the unread parameter half of the time.
      fc.option(arbParameterValue, { nil: undefined, freq: 1 }),
    )
    .map(([required, unread]) => ({
      shapeName: template.shapeName,
      parameters: unread === undefined ? required : { [UNREAD_PARAMETER_KEY]: unread, ...required },
    })),
);

/** Arbitrary for one Grant_Identity and the number of ledger rows (up to 3) that hold it. */
function arbIdentityRows(minRows: number) {
  return fc.tuple(arbCatalogIdentity, fc.integer({ min: minRows, max: 3 }));
}

/**
 * Arbitrary for the fields that differ between rows of one identity: the parameter entries in a
 * random insertion order, `grantedBy`, and an optional `expiresAt` offset from `grantedAt`.
 */
function arbRowFields(parameters: Record<string, string>) {
  const entries = Object.entries(parameters);
  return fc.record({
    entries: fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }),
    grantedBy: fc.string({ minLength: 1, maxLength: 80 }),
    expiresAfterMs: fc.option(fc.integer({ min: 1, max: MAX_EXPIRY_OFFSET_MS }), {
      nil: undefined,
    }),
  });
}

/**
 * Arbitrary for the Grant_Rows of one config as the Grant_Ledger returns them, including legacy
 * duplicates (Requirement 2.11).
 *
 * - Every row is valid against GrantRecordSchema and uses a SHAPE_CATALOG shape with every required
 *   parameter, so `validateGrant` accepts each row and `assemblePolicy` accepts the list.
 * - All rows share one configName and come from one to four Grant_Identities. Some identities carry
 *   a parameter their shape does not read, so distinct identities can resolve to equal statements.
 * - At least one identity is held by two or more rows (legacy duplicates). Rows of one identity
 *   differ in grantId, grantedAt, grantedBy, expiresAt (after grantedAt when present), and
 *   parameter key insertion order.
 * - grantId values are independent random UUIDv7 strings, unique in the list, and grantedAt values
 *   are distinct. Rows come in random order.
 */
export const arbGrantRows: fc.Arbitrary<GrantRecord[]> = fc
  .tuple(arbConfigName, arbIdentityRows(2), fc.array(arbIdentityRows(1), { maxLength: 3 }))
  .chain(([configName, duplicated, others]) => {
    const identities = [duplicated, ...others].flatMap(([identity, rowCount]) =>
      Array.from({ length: rowCount }, () => identity),
    );
    const size = identities.length;
    return fc
      .tuple(
        fc.uniqueArray(arbUuidV7, { minLength: size, maxLength: size }),
        fc.uniqueArray(arbIsoDatetime, { minLength: size, maxLength: size }),
        fc.tuple(...identities.map((identity) => arbRowFields(identity.parameters))),
      )
      .map(([grantIds, grantedAts, fields]) =>
        identities.map((identity, i): GrantRecord => {
          const { entries, grantedBy, expiresAfterMs } = fields[i];
          const grantedAt = grantedAts[i];
          return {
            grantId: grantIds[i],
            configName,
            shapeName: identity.shapeName,
            parameters: Object.fromEntries(entries),
            grantedAt,
            grantedBy,
            ...(expiresAfterMs !== undefined
              ? { expiresAt: new Date(Date.parse(grantedAt) + expiresAfterMs).toISOString() }
              : {}),
          };
        }),
      );
  })
  .chain((rows) => fc.shuffledSubarray(rows, { minLength: rows.length, maxLength: rows.length }));
