import { gzipSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbSubscriptionPayload } from './subscription-payload.arb.js';
import {
  decodeSubscriptionEvent,
  encodeSubscriptionPayload,
} from './subscription-payload.mapper.js';

const RUNS = { numRuns: 100 };

function eventFromBytes(bytes: Buffer): { awslogs: { data: string } } {
  return { awslogs: { data: bytes.toString('base64') } };
}

function eventFromText(text: string): { awslogs: { data: string } } {
  return eventFromBytes(gzipSync(Buffer.from(text, 'utf8')));
}

const REQUIRED_FIELDS = [
  'messageType',
  'owner',
  'logGroup',
  'logStream',
  'subscriptionFilters',
  'logEvents',
] as const;

/**
 * Property 14: Subscription payload round trip and decode failures
 *
 * **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.7**
 */
describe('Property 14: subscription payload round trip and decode failures', () => {
  it('encode then decode returns the original data payload', () => {
    fc.assert(
      fc.property(arbSubscriptionPayload(), (payload) => {
        const result = decodeSubscriptionEvent(encodeSubscriptionPayload(payload));
        expect(result).toEqual({ status: 'data', payload });
      }),
      RUNS,
    );
  });

  it('a CONTROL_MESSAGE payload decodes to control', () => {
    fc.assert(
      fc.property(arbSubscriptionPayload(), (payload) => {
        const control = { ...payload, messageType: 'CONTROL_MESSAGE' as const };
        expect(decodeSubscriptionEvent(encodeSubscriptionPayload(control))).toEqual({
          status: 'control',
        });
      }),
      RUNS,
    );
  });

  it('data that is not valid base64 yields reason base64', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 }), (a, b) => {
        const data = `${a}!${b}`;
        expect(decodeSubscriptionEvent({ awslogs: { data } })).toEqual({
          status: 'invalid',
          reason: 'base64',
        });
      }),
      RUNS,
    );
  });

  it('base64 of non-gzip bytes yields reason gzip', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 100 }), (bytes) => {
        // A leading 0x00 byte can never be a gzip magic header (0x1f 0x8b).
        const buf = Buffer.concat([Buffer.from([0]), Buffer.from(bytes)]);
        expect(decodeSubscriptionEvent(eventFromBytes(buf))).toEqual({
          status: 'invalid',
          reason: 'gzip',
        });
      }),
      RUNS,
    );
  });

  it('gzip of non-JSON text yields reason json', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (s) => {
        // A leading '<' can never start valid JSON.
        expect(decodeSubscriptionEvent(eventFromText(`<${s}`))).toEqual({
          status: 'invalid',
          reason: 'json',
        });
      }),
      RUNS,
    );
  });

  it('valid JSON that violates the schema yields reason schema', () => {
    fc.assert(
      fc.property(
        arbSubscriptionPayload(),
        fc.constantFrom(...REQUIRED_FIELDS),
        (payload, missing) => {
          const broken: Record<string, unknown> = { ...payload };
          delete broken[missing];
          expect(decodeSubscriptionEvent(eventFromText(JSON.stringify(broken)))).toEqual({
            status: 'invalid',
            reason: 'schema',
          });
        },
      ),
      RUNS,
    );
  });

  it('non-object JSON values yield reason schema', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer(),
          fc.string(),
          fc.boolean(),
          fc.constant(null),
          fc.array(fc.integer()),
        ),
        (value) => {
          expect(decodeSubscriptionEvent(eventFromText(JSON.stringify(value)))).toEqual({
            status: 'invalid',
            reason: 'schema',
          });
        },
      ),
      RUNS,
    );
  });
});
