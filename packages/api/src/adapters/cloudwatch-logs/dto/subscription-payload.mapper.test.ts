import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbSubscriptionPayload } from './subscription-payload.arb.js';
import type { SubscriptionPayload } from '../../../ports/subscription-payload.js';
import {
  decodeSubscriptionEvent,
  encodeSubscriptionPayload,
} from './subscription-payload.mapper.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(
  here,
  '../../../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/subscription-envelope.json',
);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { decoded: SubscriptionPayload };

const rawEvent = (value: string): { awslogs: { data: string } } => ({
  awslogs: { data: gzipSync(Buffer.from(value, 'utf8')).toString('base64') },
});

describe('subscription payload mapper', () => {
  it('decodes the spike envelope fixture', () => {
    const result = decodeSubscriptionEvent(encodeSubscriptionPayload(fixture.decoded));
    expect(result).toEqual({ status: 'data', payload: fixture.decoded });
  });

  it('round-trips arbitrary payloads', () => {
    fc.assert(
      fc.property(arbSubscriptionPayload(), (payload) => {
        expect(decodeSubscriptionEvent(encodeSubscriptionPayload(payload))).toEqual({
          status: 'data',
          payload,
        });
      }),
      { numRuns: 100 },
    );
  });

  it('returns control for CONTROL_MESSAGE', () => {
    const control = { ...fixture.decoded, messageType: 'CONTROL_MESSAGE' as const };
    expect(decodeSubscriptionEvent(encodeSubscriptionPayload(control))).toEqual({
      status: 'control',
    });
  });

  it.each([
    ['missing awslogs', {}],
    ['non-string data', { awslogs: { data: 42 } }],
    ['empty data', { awslogs: { data: '' } }],
    ['non-base64 data', { awslogs: { data: '***not base64***' } }],
  ])('reports base64 for %s', (_name, event) => {
    expect(decodeSubscriptionEvent(event)).toEqual({ status: 'invalid', reason: 'base64' });
  });

  it('reports gzip for base64 that is not gzip', () => {
    const data = Buffer.from('plain text').toString('base64');
    expect(decodeSubscriptionEvent({ awslogs: { data } })).toEqual({
      status: 'invalid',
      reason: 'gzip',
    });
  });

  it('reports json for gzip content that is not JSON', () => {
    expect(decodeSubscriptionEvent(rawEvent('{not json'))).toEqual({
      status: 'invalid',
      reason: 'json',
    });
  });

  it('reports schema for JSON that is not a subscription payload', () => {
    expect(decodeSubscriptionEvent(rawEvent('{"messageType":"DATA_MESSAGE"}'))).toEqual({
      status: 'invalid',
      reason: 'schema',
    });
  });
});
