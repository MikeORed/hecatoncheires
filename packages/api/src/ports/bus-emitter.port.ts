import type { OpsEvent } from '@hecaton/core';

/**
 * Outcome of one event of `BusEmitterPort.emitBatch`. `errorCode` is one of:
 *
 * - the `ErrorCode` that `PutEvents` reported for the entry, for example `ThrottlingException` or
 *   `InternalFailure`, with its `ErrorMessage`;
 * - the name of the error that rejected the whole `PutEvents` request that held the entry, for
 *   example `ThrottlingException` or `TimeoutError`, with its message;
 * - `EntryTooLarge` for an entry above the PutEvents_Limit (262,144 bytes), which was not sent;
 * - `MissingResultEntry` when the `PutEvents` response held no result for the entry.
 */
export type BusEntryResult =
  { status: 'ok' } | { status: 'failed'; errorCode: string; errorMessage: string };

export interface BusEmitterPort {
  /**
   * Publishes one Ops_Event to the Ops_Bus. A non-empty `correlationId` is merged into the detail
   * and replaces a `correlationId` that the detail already holds.
   *
   * Retries up to three times, with a delay of 100, 200, and 400 ms, when `PutEvents` reports the
   * entry as failed or rejects the request. Throws `InternalError` when retries are exhausted.
   * Throws `ValidationError`, before any request, when the event fails `OpsEventSchema`, which an
   * event built by a core factory never does.
   */
  emit(event: OpsEvent, correlationId?: string): Promise<void>;
  /**
   * Publishes the events in request-sized chunks (at most 10 entries and 1,048,576 bytes each, as
   * `planPutEventsBatches` plans them, sent one after another) and returns one result per input
   * event, in input order. An empty list sends nothing and returns an empty list.
   *
   * - Does not retry. An entry that `PutEvents` reports as failed, an entry above the
   *   PutEvents_Limit (not sent), and every entry of a request that `PutEvents` rejects are
   *   `failed`. A rejected request does not stop the remaining chunks.
   * - Sends the same entries for the same events, so a retry of the whole batch resends identical
   *   entries: `Time` is the invocation's `occurredAt` for `InvocationEnriched` and absent for the
   *   other detail types. EventBridge does not deduplicate; consumers of `InvocationEnriched`
   *   deduplicate on `detail.eventId`.
   * - Throws only when the request itself cannot be made: `ValidationError`, before any request,
   *   when any event fails `OpsEventSchema`.
   */
  emitBatch(events: readonly OpsEvent[]): Promise<readonly BusEntryResult[]>;
}
