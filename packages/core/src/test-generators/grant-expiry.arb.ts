import fc from 'fast-check';

import type { GrantRecord } from '../types/index.js';
import { arbGrantRows } from './grant-record.arb.js';

/** Largest distance of a generated `expiresAt` from the chosen instant: 30 days. */
const MAX_DISTANCE_MS = 30 * 24 * 60 * 60 * 1000;

/** Where a row's `expiresAt` falls relative to the chosen instant, or absent. */
type ExpiryPlacement =
  | { kind: 'none' }
  | { kind: 'before'; distanceMs: number }
  | { kind: 'at' }
  | { kind: 'after'; distanceMs: number };

const arbPlacement: fc.Arbitrary<ExpiryPlacement> = fc.oneof(
  fc.constant<ExpiryPlacement>({ kind: 'none' }),
  fc.constant<ExpiryPlacement>({ kind: 'at' }),
  fc
    .integer({ min: 1, max: MAX_DISTANCE_MS })
    .map((distanceMs): ExpiryPlacement => ({ kind: 'before', distanceMs })),
  fc
    .integer({ min: 1, max: MAX_DISTANCE_MS })
    .map((distanceMs): ExpiryPlacement => ({ kind: 'after', distanceMs })),
  // One millisecond either side of the instant, the boundary of the Expiry_Rule.
  fc.constant<ExpiryPlacement>({ kind: 'before', distanceMs: 1 }),
  fc.constant<ExpiryPlacement>({ kind: 'after', distanceMs: 1 }),
);

function applyPlacement(row: GrantRecord, placement: ExpiryPlacement, instantMs: number) {
  const { expiresAt: _drop, ...rest } = row;
  void _drop;
  switch (placement.kind) {
    case 'none':
      return rest;
    case 'at':
      return { ...rest, expiresAt: new Date(instantMs).toISOString() };
    case 'before':
      return { ...rest, expiresAt: new Date(instantMs - placement.distanceMs).toISOString() };
    case 'after':
      return { ...rest, expiresAt: new Date(instantMs + placement.distanceMs).toISOString() };
  }
}

/**
 * Arbitrary for the Grant_Rows of one config (as `arbGrantRows` generates them, so at least one
 * Grant_Identity is held by several rows) whose `expiresAt` values are placed around `instant`.
 *
 * Each row independently has no `expiresAt`, an `expiresAt` equal to `instant`, or one before or
 * after it (by one millisecond or up to 30 days). Every `expiresAt` is a `toISOString()` value.
 * Rows are otherwise valid and keep the shape of `arbGrantRows`.
 */
export function arbGrantsAroundInstant(instant: Date): fc.Arbitrary<GrantRecord[]> {
  const instantMs = instant.getTime();
  return arbGrantRows.chain((rows) =>
    fc
      .array(arbPlacement, { minLength: rows.length, maxLength: rows.length })
      .map((placements) => rows.map((row, i) => applyPlacement(row, placements[i], instantMs))),
  );
}
