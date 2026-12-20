import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { PutEventsRequestEntry, PutEventsResultEntry } from '@aws-sdk/client-eventbridge';
import {
  EVENT_DETAIL_TYPE,
  InternalError,
  OpsEventSchema,
  TELEMETRY_LIMITS,
  ValidationError,
  planPutEventsBatches,
} from '@hecaton/core';
import type { OpsEvent } from '@hecaton/core';

import type { BusEmitterPort, BusEntryResult } from '../../ports/bus-emitter.port.js';

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 100;

/**
 * Bytes that a set `Time` adds to an entry, per the EventBridge User Guide page "Calculating
 * PutEvents event entry size".
 */
const TIME_ENTRY_BYTES = 14;

/** `errorCode` of an entry above the PutEvents_Limit. `emitBatch` does not send such an entry. */
const ENTRY_TOO_LARGE = 'EntryTooLarge';
/** `errorCode` of a sent entry for which the `PutEvents` response held no result. */
const MISSING_RESULT_ENTRY = 'MissingResultEntry';
/** `errorCode` of a request that was rejected with a value that is not an `Error`. */
const UNKNOWN_ERROR = 'UnknownError';

export class BusEmitterAdapter implements BusEmitterPort {
  constructor(
    private readonly client: EventBridgeClient,
    private readonly busArn: string,
  ) {}

  async emit(event: OpsEvent, correlationId?: string): Promise<void> {
    // Factory events are frozen, so the merge builds a new detail, and the parse checks the result.
    const detail = correlationId ? { ...event.detail, correlationId } : event.detail;
    const entry = this.toEntry(parseOpsEvent({ ...event, detail }));

    let lastError: unknown;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const result = await this.client.send(new PutEventsCommand({ Entries: [entry] }));

        if ((result.FailedEntryCount ?? 0) > 0) {
          const failedEntry = result.Entries?.[0];
          lastError = new Error(
            `PutEvents failed: ${failedEntry?.ErrorCode} - ${failedEntry?.ErrorMessage}`,
          );

          if (attempt < MAX_RETRIES) {
            await this.delay(BASE_DELAY_MS * Math.pow(2, attempt));
            continue;
          }

          throw new InternalError('Failed to emit event after retries', {
            originalError: lastError instanceof Error ? lastError.message : String(lastError),
            errorCode: failedEntry?.ErrorCode,
          });
        }

        return;
      } catch (err) {
        if (err instanceof InternalError) throw err;
        lastError = err;

        if (attempt < MAX_RETRIES) {
          await this.delay(BASE_DELAY_MS * Math.pow(2, attempt));
          continue;
        }

        throw new InternalError('Failed to emit event', {
          originalError: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  async emitBatch(events: readonly OpsEvent[]): Promise<readonly BusEntryResult[]> {
    // Every event is checked before the first request, so an invalid event sends nothing.
    const entries = events.map((event, index) => this.toEntry(parseOpsEvent(event, index)));
    const sizes = entries.map(entrySize);
    const plan = planPutEventsBatches(sizes);

    // The plan places every index in exactly one batch or in `oversize`, so every slot is set.
    const results = new Array<BusEntryResult>(entries.length);
    for (const index of plan.oversize) {
      results[index] = entryTooLarge(sizes[index]);
    }
    // Requests are sent one at a time, in plan order.
    for (const batch of plan.batches) {
      const outcomes = await this.putEntries(batch.map((index) => entries[index]));
      batch.forEach((index, position) => {
        results[index] = outcomes[position];
      });
    }
    return results;
  }

  /**
   * Sends one `PutEvents` request without retry and returns one result per entry, in order; the
   * response lists its results in request order. A rejected request fails every entry and does
   * not throw, so the caller can go on with its other requests.
   */
  private async putEntries(entries: PutEventsRequestEntry[]): Promise<BusEntryResult[]> {
    try {
      const response = await this.client.send(new PutEventsCommand({ Entries: entries }));
      return entries.map((_, position) => entryResult(response.Entries?.[position]));
    } catch (err) {
      return entries.map(() => requestFailure(err));
    }
  }

  /**
   * The `PutEvents` entry of a validated event. `Time` is set only for `InvocationEnriched`, from
   * the invocation's `occurredAt`, so that a resent event is the same entry. The other detail
   * types keep the receive time that EventBridge sets when `Time` is absent.
   */
  private toEntry(event: OpsEvent): PutEventsRequestEntry {
    const entry: PutEventsRequestEntry = {
      EventBusName: this.busArn,
      Source: event.source,
      DetailType: event.detailType,
      Detail: JSON.stringify(event.detail),
    };
    if (event.detailType === EVENT_DETAIL_TYPE.INVOCATION_ENRICHED) {
      entry.Time = new Date(event.detail.invocation.occurredAt);
    }
    return entry;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Validates `candidate` with `OpsEventSchema` and returns the parsed event. Throws
 * `ValidationError` with one `path: message` issue per failure, and with the event's `index` when
 * it is part of a batch.
 */
function parseOpsEvent(candidate: unknown, index?: number): OpsEvent {
  const result = OpsEventSchema.safeParse(candidate);
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw index === undefined
      ? new ValidationError('Invalid Ops_Event', { issues })
      : new ValidationError(`Invalid Ops_Event at index ${index}`, { index, issues });
  }
  return result.data;
}

/**
 * Size of an entry as EventBridge computes it: the UTF-8 bytes of `Source`, `DetailType`,
 * `Detail`, and each `Resources` element, plus 14 when `Time` is set. `EventBusName` does not
 * count.
 */
function entrySize(entry: PutEventsRequestEntry): number {
  const fields = [entry.Source, entry.DetailType, entry.Detail, ...(entry.Resources ?? [])];
  const fieldBytes = fields.reduce(
    (total, field) => total + Buffer.byteLength(field ?? '', 'utf8'),
    0,
  );
  return fieldBytes + (entry.Time === undefined ? 0 : TIME_ENTRY_BYTES);
}

/** Result of an entry above the PutEvents_Limit, which is not sent. */
function entryTooLarge(size: number): BusEntryResult {
  const limit = TELEMETRY_LIMITS.putEventsMaxEntryBytes;
  return {
    status: 'failed',
    errorCode: ENTRY_TOO_LARGE,
    errorMessage: `Entry is ${size} bytes, above the PutEvents entry limit of ${limit} bytes`,
  };
}

/** Result of one sent entry: failed when `PutEvents` gave it an error code or no result at all. */
function entryResult(resultEntry: PutEventsResultEntry | undefined): BusEntryResult {
  if (resultEntry === undefined) {
    return {
      status: 'failed',
      errorCode: MISSING_RESULT_ENTRY,
      errorMessage: 'The PutEvents response has no result for this entry',
    };
  }
  if (resultEntry.ErrorCode) {
    return {
      status: 'failed',
      errorCode: resultEntry.ErrorCode,
      errorMessage: resultEntry.ErrorMessage ?? '',
    };
  }
  return { status: 'ok' };
}

/** Result of an entry whose whole request was rejected: the error's name and message. */
function requestFailure(err: unknown): BusEntryResult {
  return err instanceof Error
    ? { status: 'failed', errorCode: err.name, errorMessage: err.message }
    : { status: 'failed', errorCode: UNKNOWN_ERROR, errorMessage: String(err) };
}
