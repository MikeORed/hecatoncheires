import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { ValidationError } from '../../errors/validation-error.js';

/**
 * The `PutEvents` requests that `planPutEventsBatches` plans. Both arrays hold indices into its
 * `sizes` argument, not sizes, so that the caller can map each request entry and each result entry
 * back to its event.
 */
export interface PutEventsBatchPlan {
  /**
   * The entries of each request, in send order. No batch is empty, each batch holds ascending
   * indices, and the batches concatenated give every index that is not in `oversize`, in ascending
   * order.
   */
  batches: number[][];
  /** Ascending indices of the entries above the entry cap. These are in no batch. */
  oversize: number[];
}

/**
 * Splits `PutEvents` entries, given by their sizes in bytes, into requests (Requirement 12.6). The
 * limits come from `TELEMETRY_LIMITS`, and both are inclusive:
 *
 * - A batch holds at most `putEventsMaxEntries` (10) entries and at most
 *   `putEventsMaxRequestBytes` (1,048,576) bytes in total.
 * - An entry above `putEventsMaxEntryBytes` (262,144, the PutEvents_Limit) is listed in `oversize`
 *   and placed in no batch, and the caller reports it as failed without sending it. An entry of
 *   exactly 262,144 bytes is sent.
 *
 * Packing is greedy and keeps input order. The next entry starts a new batch when adding it would
 * put the current batch above either request limit, and entries are never reordered to fill a
 * batch. An entry at or below the entry cap fits an empty batch because the entry cap is below the
 * request cap, so no batch is empty and empty `sizes` gives `{ batches: [], oversize: [] }`. A
 * zero-size entry is valid and takes one of the 10 places in its batch.
 *
 * Each size must be the entry size as EventBridge computes it, which the caller measures. Per the
 * EventBridge User Guide page "Calculating PutEvents event entry size", that is the UTF-8 byte
 * length of `Source`, `DetailType`, `Detail`, and each `Resources` element, plus 14 bytes when
 * `Time` is set. Other entry members, such as `EventBusName`, do not count.
 *
 * @throws ValidationError when a size is not a non-negative integer (negative, fractional, NaN, or
 *   infinite), with every such index in `details.invalidIndices`. A size like that means the
 *   measurement is wrong, so the function returns no plan instead of sending an entry of unknown
 *   size or reporting a measurement fault as an oversize entry.
 */
export function planPutEventsBatches(sizes: readonly number[]): PutEventsBatchPlan {
  assertValidSizes(sizes);

  const { putEventsMaxEntries, putEventsMaxRequestBytes, putEventsMaxEntryBytes } =
    TELEMETRY_LIMITS;
  const batches: number[][] = [];
  const oversize: number[] = [];
  let batch: number[] = [];
  let batchBytes = 0;

  for (let index = 0; index < sizes.length; index++) {
    const size = sizes[index];
    if (size > putEventsMaxEntryBytes) {
      oversize.push(index);
      continue;
    }
    if (batch.length === putEventsMaxEntries || batchBytes + size > putEventsMaxRequestBytes) {
      batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(index);
    batchBytes += size;
  }
  if (batch.length > 0) {
    batches.push(batch);
  }

  return { batches, oversize };
}

/**
 * Throws `ValidationError` with every index whose size is not a non-negative integer. The index
 * loop also reads array holes, as `undefined`, so a hole is rejected instead of being skipped.
 */
function assertValidSizes(sizes: readonly number[]): void {
  const invalidIndices: number[] = [];
  for (let index = 0; index < sizes.length; index++) {
    const size = sizes[index];
    if (!Number.isInteger(size) || size < 0) {
      invalidIndices.push(index);
    }
  }
  if (invalidIndices.length > 0) {
    throw new ValidationError('PutEvents entry sizes must be non-negative integers', {
      invalidIndices,
    });
  }
}
