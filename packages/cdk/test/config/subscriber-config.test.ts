import { describe, expect, it } from 'vitest';
import {
  SUBSCRIBER_CONFIG_CONTEXT_KEY,
  SUBSCRIBER_PROTOCOLS,
  parseSubscriberConfig,
  subscriberIdentity,
} from '../../lib/config/subscriber-config.js';

// ---------------------------------------------------------------------------
// Subscriber_Config parser unit tests
// Validates: Requirements 21.4, 21.5, 21.6, 21.7, 21.8, 21.10
// ---------------------------------------------------------------------------

const EMAIL = { protocol: 'email', endpoint: 'ops@example.com' } as const;
const HTTPS = { protocol: 'https', endpoint: 'https://hooks.example.com/notify' } as const;

/** Stands in for a token or password inside an endpoint. Errors must never contain it. */
const SENTINEL = 'sentinel-not-a-credential';

/** The error message of `parseSubscriberConfig(raw)`. Fails the test when nothing is thrown. */
function errorOf(raw: unknown): string {
  try {
    parseSubscriberConfig(raw);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('expected parseSubscriberConfig to throw');
}

describe('parseSubscriberConfig', () => {
  describe('accepted values', () => {
    it('returns no entries when the context key is absent (Requirement 21.8)', () => {
      expect(parseSubscriberConfig(undefined)).toEqual([]);
    });

    it.each([[[]], ['[]'], [' [ ] ']])('returns no entries for the empty list %j', (raw) => {
      expect(parseSubscriberConfig(raw)).toEqual([]);
    });

    it('parses one email entry from an array, the cdk.json form', () => {
      expect(parseSubscriberConfig([EMAIL])).toEqual([EMAIL]);
    });

    it('parses one https entry from a JSON string, the -c form', () => {
      expect(parseSubscriberConfig(JSON.stringify([HTTPS]))).toEqual([HTTPS]);
    });

    it('gives the same entries, in order, for the array and the JSON string forms', () => {
      const entries = [EMAIL, HTTPS];
      expect(parseSubscriberConfig(entries)).toEqual(entries);
      expect(parseSubscriberConfig(JSON.stringify(entries))).toEqual(entries);
    });

    it('trims endpoints', () => {
      expect(
        parseSubscriberConfig([{ protocol: 'email', endpoint: '  ops@example.com\n' }]),
      ).toEqual([EMAIL]);
    });

    it('reads the notificationSubscribers context key and supports email and https only', () => {
      expect(SUBSCRIBER_CONFIG_CONTEXT_KEY).toBe('notificationSubscribers');
      expect(SUBSCRIBER_PROTOCOLS).toEqual(['email', 'https']);
    });
  });

  describe('rejected values (Requirement 21.7)', () => {
    it('rejects a string that is not valid JSON', () => {
      const message = errorOf('[{"protocol":"email"');
      expect(message).toContain('Invalid Subscriber_Config (context key notificationSubscribers)');
      expect(message).toContain('the value is not valid JSON');
    });

    it.each([
      [{}, 'object'],
      ['{}', 'object'],
      ['"ops@example.com"', 'string'],
      [42, 'number'],
      [null, 'null'],
    ])('rejects %j, which is not an array', (raw, type) => {
      expect(errorOf(raw)).toContain(
        `expected a JSON array of { protocol, endpoint } entries, got ${type}`,
      );
    });

    it.each([
      ['ops@example.com', 'string'],
      [null, 'null'],
      [[EMAIL], 'array'],
    ])('rejects the entry %j, which is not an object', (entry, type) => {
      expect(errorOf([entry])).toContain(
        `notificationSubscribers[0]: expected an object with protocol and endpoint, got ${type}`,
      );
    });

    it.each(['sms', 'http', 'lambda', 'email-json', 'HTTPS'])(
      'rejects the unsupported protocol %s, naming the entry and its protocol',
      (protocol) => {
        expect(errorOf([EMAIL, { protocol, endpoint: 'team@example.com' }])).toContain(
          `notificationSubscribers[1] (${protocol}): protocol is not supported;` +
            ' supported protocols are email, https',
        );
      },
    );

    it('rejects a missing protocol and a protocol that is not a string', () => {
      const message = errorOf([{ endpoint: 'ops@example.com' }, { protocol: 7, endpoint: 'x' }]);
      expect(message).toContain('notificationSubscribers[0]: protocol is missing');
      expect(message).toContain(
        'notificationSubscribers[1]: protocol must be a string, got number',
      );
    });

    it.each([
      ['email', ''],
      ['email', '   '],
      ['https', '\t\n'],
    ])(
      'rejects the empty %s endpoint %j, naming the entry and its protocol',
      (protocol, endpoint) => {
        expect(errorOf([{ protocol, endpoint }])).toContain(
          `notificationSubscribers[0] (${protocol}): endpoint is empty`,
        );
      },
    );

    it('rejects a missing endpoint and an endpoint that is not a string', () => {
      const message = errorOf([{ protocol: 'https' }, { protocol: 'email', endpoint: 5 }]);
      expect(message).toContain('notificationSubscribers[0] (https): endpoint is missing');
      expect(message).toContain(
        'notificationSubscribers[1] (email): endpoint must be a string, got number',
      );
    });

    it.each([
      'ops.example.com',
      'ops@@example.com',
      'ops@team@example.com',
      'ops @example.com',
      '@example.com',
      'ops@',
    ])('rejects the malformed email address %j', (endpoint) => {
      expect(errorOf([{ protocol: 'email', endpoint }])).toContain(
        'notificationSubscribers[0] (email): endpoint is not an email address',
      );
    });

    // The label shows the origin when the endpoint parses as an http or https URL.
    it.each([
      [
        'http://hooks.example.com/notify',
        '(https, http://hooks.example.com): endpoint uses http://, only https:// is supported',
      ],
      ['ftp://hooks.example.com/notify', '(https): endpoint must be an https:// URL'],
      ['hooks.example.com/notify', '(https): endpoint must be an https:// URL'],
      [
        'https:hooks.example.com/notify',
        '(https, https://hooks.example.com): endpoint must be an https:// URL',
      ],
      ['https://', '(https): endpoint is not a valid URL'],
      ['https://hooks example.com/notify', '(https): endpoint is not a valid URL'],
      [
        'https://hooks.example.com/no tify',
        '(https, https://hooks.example.com): endpoint is not a valid URL',
      ],
    ])('rejects the https endpoint %j', (endpoint, issue) => {
      expect(errorOf([{ protocol: 'https', endpoint }])).toContain(
        `notificationSubscribers[0] ${issue}`,
      );
    });

    it('rejects a field other than protocol and endpoint', () => {
      expect(errorOf([{ ...EMAIL, rawMessageDelivery: true }])).toContain(
        'notificationSubscribers[0] (email): unknown field "rawMessageDelivery";' +
          ' an entry has only protocol and endpoint',
      );
    });

    it('rejects a duplicate email address, ignoring letter case', () => {
      const message = errorOf([EMAIL, HTTPS, { protocol: 'email', endpoint: 'OPS@Example.com' }]);
      expect(message).toContain(
        'notificationSubscribers[2] (email): duplicates notificationSubscribers[0]',
      );
    });

    it('rejects a duplicate URL in another spelling or with credentials', () => {
      const message = errorOf([
        HTTPS,
        { protocol: 'https', endpoint: 'https://HOOKS.example.com:443/notify' },
        { protocol: 'https', endpoint: `https://operator:${SENTINEL}@hooks.example.com/notify` },
      ]);
      expect(message).toContain(
        'notificationSubscribers[1] (https, https://hooks.example.com): duplicates' +
          ' notificationSubscribers[0]',
      );
      expect(message).toContain(
        'notificationSubscribers[2] (https, https://hooks.example.com): duplicates' +
          ' notificationSubscribers[0]',
      );
      expect(message).not.toContain(SENTINEL);
    });

    it('reports every invalid entry in one error', () => {
      const message = errorOf([
        { protocol: 'sms', endpoint: 'ops@example.com' },
        HTTPS,
        { protocol: 'email', endpoint: '' },
      ]);
      expect(message).toContain('notificationSubscribers[0] (sms)');
      expect(message).toContain('notificationSubscribers[2] (email)');
      expect(message).not.toContain('notificationSubscribers[1]');
    });
  });

  describe('error messages never repeat an endpoint (Requirement 21.6)', () => {
    const URL_WITH_CREDENTIALS =
      `http://operator:${SENTINEL}@hooks.example.com:8443/notify/${SENTINEL}` +
      `?key=${SENTINEL}#${SENTINEL}`;

    it('shows an http or https endpoint by its origin only', () => {
      const message = errorOf([{ protocol: 'https', endpoint: URL_WITH_CREDENTIALS }]);
      expect(message).toContain(
        'notificationSubscribers[0] (https, http://hooks.example.com:8443): endpoint uses http://',
      );
      expect(message).not.toContain(SENTINEL);
      expect(message).not.toContain('operator');
      expect(message).not.toContain('/notify');
    });

    it('does not repeat invalid JSON input', () => {
      const raw = `[{"protocol":"https","endpoint":"https://hooks.example.com/${SENTINEL}"`;
      expect(errorOf(raw)).not.toContain(SENTINEL);
    });

    it('does not repeat an email address', () => {
      expect(errorOf([EMAIL, EMAIL])).not.toContain('ops@');
    });

    it('does not repeat a protocol, endpoint, or field name that carries endpoint text', () => {
      const url = `https://hooks.example.com/${SENTINEL}`;
      const message = errorOf([
        { protocol: url, endpoint: 'ops@example.com' },
        { protocol: 'email', endpoint: url },
        { ...EMAIL, [url]: true },
      ]);
      expect(message).toContain('notificationSubscribers[0]: protocol is not supported');
      expect(message).toContain(
        'notificationSubscribers[1] (email, https://hooks.example.com): endpoint is not an email',
      );
      expect(message).toContain(
        'notificationSubscribers[2] (email): unknown field (name not shown)',
      );
      expect(message).not.toContain(SENTINEL);
    });
  });
});

describe('subscriberIdentity', () => {
  it('compares email addresses without letter case', () => {
    expect(subscriberIdentity({ protocol: 'email', endpoint: 'Ops@Example.COM' })).toBe(
      subscriberIdentity(EMAIL),
    );
  });

  it('compares URLs in normalized form, without credentials', () => {
    const identity = subscriberIdentity({
      protocol: 'https',
      endpoint: `https://operator:${SENTINEL}@HOOKS.example.com:443/notify`,
    });
    expect(identity).toBe(subscriberIdentity(HTTPS));
    expect(identity).not.toContain(SENTINEL);
  });

  it('tells different paths and protocols apart', () => {
    const alerts = subscriberIdentity({
      protocol: 'https',
      endpoint: 'https://hooks.example.com/a',
    });
    expect(alerts).not.toBe(subscriberIdentity(HTTPS));
    expect(subscriberIdentity(EMAIL)).not.toBe(subscriberIdentity(HTTPS));
  });
});
