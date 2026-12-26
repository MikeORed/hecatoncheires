import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LOAD_BATCH_SIZE } from '../live/budget.js';
import {
  buildLoadRecord,
  buildSubscriptionEvent,
  readBaseRecord,
  SYNTHETIC_FIXTURE_DIR,
} from './synthetic-records.js';

const INPUT = {
  account: '123456789012',
  region: 'us-east-1',
  profileEntityId: 'abc123def456',
  timestamp: '2026-12-25T12:00:00Z',
};
const FIXTURES = ['plain-invocation.json', 'tool-use.json', 'guardrail-intervention.json'];

describe('buildLoadRecord', () => {
  it.each(FIXTURES)('strips tokens, guardrail and tool use from %s', (name) => {
    const { record, requestId } = buildLoadRecord(
      readBaseRecord(SYNTHETIC_FIXTURE_DIR, name),
      INPUT,
    );
    const text = JSON.stringify(record);
    expect((record['input'] as Record<string, unknown>)['inputTokenCount']).toBe(0);
    expect((record['output'] as Record<string, unknown>)['outputTokenCount']).toBe(0);
    expect(text).not.toMatch(/guardrail/i);
    expect(text).not.toContain('toolUse');
    expect(text).not.toContain('tool_use');
    expect(record['requestId']).toBe(requestId);
    expect(record['timestamp']).toBe(INPUT.timestamp);
    expect(record['modelId']).toBe(
      'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123def456',
    );
  });

  it('draws a fresh request id each time', () => {
    const base = readBaseRecord(SYNTHETIC_FIXTURE_DIR, 'plain-invocation.json');
    expect(buildLoadRecord(base, INPUT).requestId).not.toBe(buildLoadRecord(base, INPUT).requestId);
  });
});

describe('buildSubscriptionEvent', () => {
  it('keeps a full batch of the largest fixture under 256 KiB', () => {
    const sizes = FIXTURES.map(
      (n) => JSON.stringify(readBaseRecord(SYNTHETIC_FIXTURE_DIR, n)).length,
    );
    const largest = FIXTURES[sizes.indexOf(Math.max(...sizes))] as string;
    const base = readBaseRecord(SYNTHETIC_FIXTURE_DIR, largest);
    const records = Array.from(
      { length: LOAD_BATCH_SIZE },
      () => buildLoadRecord(base, INPUT).record,
    );
    const event = buildSubscriptionEvent(records, {
      account: INPUT.account,
      logGroup: '/aws/bedrock/x',
      filterName: 'f',
      nowMs: 1,
    }) as { awslogs: { data: string } };
    expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThan(256 * 1024);
    const decoded = JSON.parse(gunzipSync(Buffer.from(event.awslogs.data, 'base64')).toString());
    expect(decoded.logEvents).toHaveLength(LOAD_BATCH_SIZE);
  });
});
