import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MockInstance } from 'vitest';
import { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import type { PutEventsCommand, PutEventsRequestEntry } from '@aws-sdk/client-eventbridge';
import {
  EVENT_SOURCE,
  EVENT_DETAIL_TYPE,
  InternalError,
  TELEMETRY_LIMITS,
  ValidationError,
  createGrantChangedEvent,
  createInvocationEnrichedEvent,
} from '@hecaton/core';
import type { EnrichedInvocation, OpsEvent } from '@hecaton/core';

import { BusEmitterAdapter } from './bus-emitter.adapter.js';

const BUS_ARN = 'arn:aws:events:us-east-1:123:event-bus/ops';

/** A GrantChanged event for the grant `grant-{n}`. */
function grantEvent(n: number): OpsEvent {
  return createGrantChangedEvent({
    configName: 'test-agent',
    grantId: `grant-${n}`,
    shapeName: 'core-invocation',
    action: 'granted',
    timestamp: '2026-07-20T12:00:00.000Z',
  });
}

/** Canonical v1 example from the design ("Canonical record"): the spike fixture `tool-use.json`. */
const INVOCATION: EnrichedInvocation = {
  canonicalVersion: 1,
  invocationId: 'bedrock:44444444-4444-4444-8444-444444444444',
  requestId: '44444444-4444-4444-8444-444444444444',
  occurredAt: '2026-12-19T21:39:56Z',
  accountId: '111111111111',
  region: 'us-east-1',
  inferenceRegion: 'us-east-2',
  operation: 'ConverseStream',
  stage: 'dev',
  configName: 'test-managed',
  agentId: 'agent-0001',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profileEntityId: 'a1b2c3d4e5f6',
  profileLabel: 'primary',
  foundationModelId: 'us.anthropic.claude-sonnet-4',
  inputTokens: 2455,
  outputTokens: 57,
  totalTokens: 2512,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  latencyMs: 1070,
  stopReason: 'tool_use',
  guardrail: { outcome: 'passed', guardrailId: 'g1h2i3j4k5l6', interventionFilterTypes: [] },
  toolNames: ['read'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
};

/** The InvocationEnriched event of INVOCATION under `requestId`, with `count` copies of `toolName`. */
function enrichedEvent(requestId: string, toolName = 'read', count = 1): OpsEvent {
  return createInvocationEnrichedEvent({
    ...INVOCATION,
    invocationId: `bedrock:${requestId}`,
    requestId,
    toolNames: Array.from({ length: count }, () => toolName),
    toolUseCount: count,
  });
}

/**
 * Entry size by the rule of the EventBridge User Guide page "Calculating PutEvents event entry
 * size": UTF-8 bytes of Source, DetailType, and Detail, plus 14 when Time is set.
 */
function eventBridgeSize(entry: PutEventsRequestEntry): number {
  const bytes = (value: string | undefined) => Buffer.byteLength(value ?? '', 'utf8');
  const timeBytes = entry.Time === undefined ? 0 : 14;
  return bytes(entry.Source) + bytes(entry.DetailType) + bytes(entry.Detail) + timeBytes;
}

function grantIdsOf(entries: readonly PutEventsRequestEntry[]): string[] {
  return entries.map((entry) => JSON.parse(entry.Detail ?? '{}').grantId);
}

describe('BusEmitterAdapter', () => {
  let mockClient: { send: ReturnType<typeof vi.fn> };
  let adapter: BusEmitterAdapter;
  let delaySpy: MockInstance<(ms: number) => Promise<void>>;

  const testEvent = grantEvent(1);

  /** The entries of each PutEvents request, in send order. */
  function sentRequests(): PutEventsRequestEntry[][] {
    return mockClient.send.mock.calls.map(
      ([command]) => (command as PutEventsCommand).input.Entries ?? [],
    );
  }

  /** Every request succeeds, with one result per entry. */
  function acceptEveryEntry(): void {
    mockClient.send.mockImplementation(async (command: PutEventsCommand) => ({
      FailedEntryCount: 0,
      Entries: (command.input.Entries ?? []).map((_, i) => ({ EventId: `event-${i}` })),
    }));
  }

  beforeEach(() => {
    mockClient = { send: vi.fn() };
    adapter = new BusEmitterAdapter(mockClient as unknown as EventBridgeClient, BUS_ARN);
    // Mock the private delay method to resolve immediately
    delaySpy = vi
      .spyOn(adapter as unknown as { delay: (ms: number) => Promise<void> }, 'delay')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('emit', () => {
    it('sends PutEventsCommand with correct entry', async () => {
      mockClient.send.mockResolvedValue({ FailedEntryCount: 0, Entries: [{}] });
      await adapter.emit(testEvent);

      expect(mockClient.send).toHaveBeenCalledOnce();
      const command = mockClient.send.mock.calls[0][0];
      expect(command.input.Entries[0].EventBusName).toBe(BUS_ARN);
      expect(command.input.Entries[0].Source).toBe(EVENT_SOURCE.API);
      expect(command.input.Entries[0].DetailType).toBe(EVENT_DETAIL_TYPE.GRANT_CHANGED);
      expect(JSON.parse(command.input.Entries[0].Detail)).toEqual(testEvent.detail);
      expect(command.input.Entries[0]).not.toHaveProperty('Time');
    });

    it('includes correlationId in detail when present', async () => {
      mockClient.send.mockResolvedValue({ FailedEntryCount: 0, Entries: [{}] });
      await adapter.emit(testEvent, 'corr-123');

      const command = mockClient.send.mock.calls[0][0];
      const detail = JSON.parse(command.input.Entries[0].Detail);
      expect(detail).toEqual({ ...testEvent.detail, correlationId: 'corr-123' });
      expect(testEvent.detail).not.toHaveProperty('correlationId');
    });

    it('replaces a correlationId that the detail already holds', async () => {
      mockClient.send.mockResolvedValue({ FailedEntryCount: 0, Entries: [{}] });
      const event = createGrantChangedEvent(
        {
          configName: 'test-agent',
          grantId: 'grant-1',
          shapeName: 'core-invocation',
          action: 'granted',
          timestamp: '2026-07-20T12:00:00.000Z',
        },
        'from-factory',
      );
      await adapter.emit(event, 'corr-123');

      const detail = JSON.parse(mockClient.send.mock.calls[0][0].input.Entries[0].Detail);
      expect(detail.correlationId).toBe('corr-123');
    });

    it('retries on FailedEntryCount > 0 and succeeds on retry', async () => {
      mockClient.send
        .mockResolvedValueOnce({
          FailedEntryCount: 1,
          Entries: [{ ErrorCode: 'InternalFailure', ErrorMessage: 'oops' }],
        })
        .mockResolvedValueOnce({ FailedEntryCount: 0, Entries: [{}] });

      await adapter.emit(testEvent);

      expect(mockClient.send).toHaveBeenCalledTimes(2);
    });

    it('throws InternalError after all retries exhausted on FailedEntryCount', async () => {
      mockClient.send.mockResolvedValue({
        FailedEntryCount: 1,
        Entries: [{ ErrorCode: 'InternalFailure', ErrorMessage: 'persistent failure' }],
      });

      await expect(adapter.emit(testEvent)).rejects.toThrow(InternalError);
      expect(mockClient.send).toHaveBeenCalledTimes(4); // initial + 3 retries
      expect(delaySpy.mock.calls).toEqual([[100], [200], [400]]);
    });

    it('throws InternalError on SDK exception after retries', async () => {
      mockClient.send.mockRejectedValue(new Error('Network error'));

      await expect(adapter.emit(testEvent)).rejects.toThrow(InternalError);
      expect(mockClient.send).toHaveBeenCalledTimes(4);
      expect(delaySpy.mock.calls).toEqual([[100], [200], [400]]);
    });

    it('throws ValidationError and sends nothing for an event that fails the envelope', async () => {
      const invalid = {
        ...testEvent,
        detail: { ...testEvent.detail, timestamp: 'yesterday' },
      } as unknown as OpsEvent;

      await expect(adapter.emit(invalid)).rejects.toThrow(ValidationError);
      expect(mockClient.send).not.toHaveBeenCalled();
    });
  });

  describe('emitBatch', () => {
    it('sends nothing and returns no results for no events', async () => {
      await expect(adapter.emitBatch([])).resolves.toEqual([]);
      expect(mockClient.send).not.toHaveBeenCalled();
    });

    it.each([
      { count: 1, requestSizes: [1] },
      { count: 10, requestSizes: [10] },
      { count: 11, requestSizes: [10, 1] },
      { count: 25, requestSizes: [10, 10, 5] },
    ])(
      'sends $count events in requests of $requestSizes entries, in input order',
      async ({ count, requestSizes }) => {
        acceptEveryEntry();
        const events = Array.from({ length: count }, (_, i) => grantEvent(i));

        const results = await adapter.emitBatch(events);

        const requests = sentRequests();
        expect(requests.map((entries) => entries.length)).toEqual(requestSizes);
        expect(grantIdsOf(requests.flat())).toEqual(events.map((_, i) => `grant-${i}`));
        expect(results).toEqual(events.map(() => ({ status: 'ok' })));
      },
    );

    it('builds each entry like emit: bus, source, detail type, and the detail as JSON', async () => {
      acceptEveryEntry();

      await adapter.emitBatch([testEvent]);

      const [entry] = sentRequests()[0];
      expect(entry.EventBusName).toBe(BUS_ARN);
      expect(entry.Source).toBe(EVENT_SOURCE.API);
      expect(entry.DetailType).toBe(EVENT_DETAIL_TYPE.GRANT_CHANGED);
      expect(JSON.parse(entry.Detail ?? '')).toEqual(testEvent.detail);
    });

    it('starts a new request before 10 entries when the next entry would pass 1 MiB, counting UTF-8 bytes', async () => {
      acceptEveryEntry();
      // Each name is 48 two-byte characters (é): about 229 KB of UTF-8 per entry but about 118 K
      // UTF-16 code units, so four entries fit a request by bytes while six would by string length.
      const events = Array.from({ length: 6 }, (_, i) =>
        enrichedEvent(`00000000-0000-4000-8000-00000000000${i}`, '\u00e9'.repeat(48), 2300),
      );

      const results = await adapter.emitBatch(events);

      const requests = sentRequests();
      for (const entry of requests.flat()) {
        expect(eventBridgeSize(entry)).toBeGreaterThan(
          TELEMETRY_LIMITS.putEventsMaxRequestBytes / 5,
        );
        expect(eventBridgeSize(entry)).toBeLessThanOrEqual(TELEMETRY_LIMITS.putEventsMaxEntryBytes);
      }
      expect(requests.map((entries) => entries.length)).toEqual([4, 2]);
      expect(results).toEqual(events.map(() => ({ status: 'ok' })));
    });

    it('reports an entry above the PutEvents_Limit as EntryTooLarge without sending it', async () => {
      acceptEveryEntry();
      const oversize = enrichedEvent('99999999-9999-4999-8999-999999999999', 'x'.repeat(97), 2700);
      const events = [grantEvent(0), oversize, grantEvent(2)];

      const results = await adapter.emitBatch(events);

      const requests = sentRequests();
      expect(requests).toHaveLength(1);
      expect(grantIdsOf(requests[0])).toEqual(['grant-0', 'grant-2']);
      expect(results).toEqual([
        { status: 'ok' },
        {
          status: 'failed',
          errorCode: 'EntryTooLarge',
          errorMessage: expect.stringContaining('above the PutEvents entry limit of 262144 bytes'),
        },
        { status: 'ok' },
      ]);
    });

    it('maps per-entry failures to the input index across requests', async () => {
      mockClient.send
        .mockResolvedValueOnce({
          FailedEntryCount: 2,
          Entries: Array.from({ length: 10 }, (_, i) => {
            if (i === 2) return { ErrorCode: 'ThrottlingException', ErrorMessage: 'Rate exceeded' };
            if (i === 7) return { ErrorCode: 'InternalFailure', ErrorMessage: 'oops' };
            return { EventId: `event-${i}` };
          }),
        })
        .mockResolvedValueOnce({
          FailedEntryCount: 1,
          Entries: Array.from({ length: 5 }, (_, i) =>
            i === 3
              ? { ErrorCode: 'MalformedDetail', ErrorMessage: 'bad detail' }
              : { EventId: `event-${10 + i}` },
          ),
        });
      const events = Array.from({ length: 15 }, (_, i) => grantEvent(i));

      const results = await adapter.emitBatch(events);

      expect(mockClient.send).toHaveBeenCalledTimes(2);
      const failures = new Map([
        [2, { errorCode: 'ThrottlingException', errorMessage: 'Rate exceeded' }],
        [7, { errorCode: 'InternalFailure', errorMessage: 'oops' }],
        [13, { errorCode: 'MalformedDetail', errorMessage: 'bad detail' }],
      ]);
      expect(results).toEqual(
        events.map((_, i) => {
          const failure = failures.get(i);
          return failure ? { status: 'failed', ...failure } : { status: 'ok' };
        }),
      );
    });

    it('fails every entry of a rejected request, sends the other requests, and does not retry', async () => {
      const throttled = Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
      mockClient.send
        .mockResolvedValueOnce({ FailedEntryCount: 0, Entries: Array(10).fill({}) })
        .mockRejectedValueOnce(throttled)
        .mockResolvedValueOnce({ FailedEntryCount: 0, Entries: Array(5).fill({}) });
      const events = Array.from({ length: 25 }, (_, i) => grantEvent(i));

      const results = await adapter.emitBatch(events);

      expect(mockClient.send).toHaveBeenCalledTimes(3);
      expect(delaySpy).not.toHaveBeenCalled();
      expect(results).toEqual(
        events.map((_, i) =>
          i >= 10 && i < 20
            ? { status: 'failed', errorCode: 'ThrottlingException', errorMessage: 'Rate exceeded' }
            : { status: 'ok' },
        ),
      );
    });

    it('fails the entries for which the response holds no result', async () => {
      mockClient.send.mockResolvedValue({ FailedEntryCount: 0, Entries: [{ EventId: 'event-0' }] });

      const results = await adapter.emitBatch([grantEvent(0), grantEvent(1), grantEvent(2)]);

      const missing = {
        status: 'failed',
        errorCode: 'MissingResultEntry',
        errorMessage: expect.any(String),
      };
      expect(results).toEqual([{ status: 'ok' }, missing, missing]);
    });

    it('sets Time from occurredAt for InvocationEnriched and leaves it unset for other detail types', async () => {
      acceptEveryEntry();

      await adapter.emitBatch([enrichedEvent(INVOCATION.requestId), testEvent]);

      const [enriched, grant] = sentRequests()[0];
      expect(enriched.Time).toEqual(new Date('2026-12-19T21:39:56Z'));
      expect(enriched.Source).toBe(EVENT_SOURCE.ENRICHMENT);
      expect(enriched.DetailType).toBe(EVENT_DETAIL_TYPE.INVOCATION_ENRICHED);
      expect(grant).not.toHaveProperty('Time');
    });

    it('sends identical entries when the same events are sent again later', async () => {
      acceptEveryEntry();
      vi.useFakeTimers({ toFake: ['Date'] });
      const events = [enrichedEvent(INVOCATION.requestId), testEvent];

      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      await adapter.emitBatch(events);
      vi.setSystemTime(new Date('2031-06-01T12:00:00Z'));
      await adapter.emitBatch(events);

      const [first, second] = sentRequests();
      expect(second).toEqual(first);
    });

    it('throws ValidationError naming the index and sends nothing when any event is invalid', async () => {
      const invalid = {
        ...testEvent,
        detail: { ...testEvent.detail, envelopeVersion: 2 },
      } as unknown as OpsEvent;

      const error = await adapter.emitBatch([grantEvent(0), invalid]).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).details).toMatchObject({ index: 1 });
      expect(mockClient.send).not.toHaveBeenCalled();
    });
  });
});
