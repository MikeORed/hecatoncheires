import { URL } from 'node:url';

/** CDK context key that holds the Subscriber_Config (Requirement 21.5). */
export const SUBSCRIBER_CONFIG_CONTEXT_KEY = 'notificationSubscribers';

/**
 * Protocols a Subscriber_Config entry can name (Requirement 21.10). Slack and PagerDuty are
 * reached through an `https` endpoint or an AWS Chatbot integration, which this config does not
 * cover.
 */
export const SUBSCRIBER_PROTOCOLS = ['email', 'https'] as const;

/** A protocol from `SUBSCRIBER_PROTOCOLS`. */
export type SubscriberProtocol = (typeof SUBSCRIBER_PROTOCOLS)[number];

/** One Subscriber_Config entry: one Notification_Topic subscription. */
export interface SubscriberEntry {
  readonly protocol: SubscriberProtocol;
  /** An email address for `email`, an `https://` URL for `https`. */
  readonly endpoint: string;
}

const EXPECTED = 'a JSON array of { protocol, endpoint } entries';

/** One "@", a non-empty local part and domain, and no whitespace. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

/** Values short and plain enough to repeat in an error. Endpoint text never matches. */
const PRINTABLE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

const ENDPOINT_CHECKS: Record<SubscriberProtocol, (endpoint: string) => string | undefined> = {
  email: (endpoint) =>
    EMAIL_SHAPE.test(endpoint)
      ? undefined
      : 'endpoint is not an email address (expected one "@" and no whitespace)',
  https: (endpoint) => {
    if (/^http:\/\//i.test(endpoint)) return 'endpoint uses http://, only https:// is supported';
    if (!/^https:\/\//i.test(endpoint)) return 'endpoint must be an https:// URL';
    if (/\s/.test(endpoint) || parseUrl(endpoint) === undefined) {
      return 'endpoint is not a valid URL';
    }
    return undefined;
  },
};

/**
 * Parses the Subscriber_Config context value.
 *
 * Accepts `undefined` (key absent: no subscription), an array of entries (a `cdk.json` value), or
 * a string that holds a JSON array (the CDK CLI passes every `-c key=value` value as a string).
 * Each entry is `{ protocol, endpoint }` with protocol `email` or `https`. Endpoints are trimmed.
 *
 * Rejected: invalid JSON, a value that is not an array, an entry that is not an object, a field
 * other than `protocol` and `endpoint`, a missing or unsupported protocol, a missing or empty
 * endpoint, an `email` endpoint without exactly one "@" or with whitespace, an `https` endpoint
 * that is not an `https://` URL, and duplicates. Two entries are duplicates when they have the
 * same `subscriberIdentity`: SNS keeps one subscription per protocol and endpoint, and two stack
 * resources for one subscription would unsubscribe each other when one is removed.
 *
 * @throws Error listing every invalid entry by index and protocol. The message never repeats an
 *   endpoint, which can carry a credential; an http or https endpoint is shown by its origin only.
 */
export function parseSubscriberConfig(raw: unknown): SubscriberEntry[] {
  if (raw === undefined) return [];
  const value = typeof raw === 'string' ? parseJson(raw) : raw;
  if (!Array.isArray(value)) {
    throw invalid([`expected ${EXPECTED}, got ${typeName(value)}`]);
  }

  const entries: SubscriberEntry[] = [];
  const issues: string[] = [];
  const firstIndexByIdentity = new Map<string, number>();
  value.forEach((item: unknown, index: number) => {
    const result = parseEntry(item, index);
    if (!result.ok) {
      issues.push(...result.issues);
      return;
    }
    const identity = subscriberIdentity(result.entry);
    const first = firstIndexByIdentity.get(identity);
    if (first !== undefined) {
      issues.push(`${result.label}: duplicates ${entryName(first)}`);
      return;
    }
    firstIndexByIdentity.set(identity, index);
    entries.push(result.entry);
  });

  if (issues.length > 0) throw invalid(issues);
  return entries;
}

/**
 * Identity of an entry. Entries with one identity are duplicates. Email addresses compare
 * without letter case. URLs compare in normalized form (scheme and host case, default port)
 * without their credentials.
 */
export function subscriberIdentity(entry: SubscriberEntry): string {
  if (entry.protocol === 'email') return `email ${entry.endpoint.toLowerCase()}`;
  const url = parseUrl(entry.endpoint);
  if (url === undefined) return `https ${entry.endpoint}`;
  url.username = '';
  url.password = '';
  return `https ${url.href}`;
}

type EntryResult =
  { ok: true; entry: SubscriberEntry; label: string } | { ok: false; issues: string[] };

function parseEntry(item: unknown, index: number): EntryResult {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    const issue = `expected an object with protocol and endpoint, got ${typeName(item)}`;
    return { ok: false, issues: [`${entryName(index)}: ${issue}`] };
  }
  const { protocol, endpoint, ...extra } = item as Record<string, unknown>;
  const label = entryLabel(index, protocol, endpoint);
  const issues: string[] = [];

  const extraFields = Object.keys(extra);
  if (extraFields.length > 0) {
    const names = extraFields.map((key) => (PRINTABLE.test(key) ? `"${key}"` : '(name not shown)'));
    issues.push(
      `unknown field${extraFields.length > 1 ? 's' : ''} ${names.join(', ')};` +
        ' an entry has only protocol and endpoint',
    );
  }

  const supported = `supported protocols are ${SUBSCRIBER_PROTOCOLS.join(', ')}`;
  if (protocol === undefined) {
    issues.push(`protocol is missing; ${supported}`);
  } else if (typeof protocol !== 'string') {
    issues.push(`protocol must be a string, got ${typeName(protocol)}; ${supported}`);
  } else if (!isSubscriberProtocol(protocol)) {
    issues.push(`protocol is not supported; ${supported}`);
  }

  const endpointText = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (endpoint === undefined) {
    issues.push('endpoint is missing');
  } else if (typeof endpoint !== 'string') {
    issues.push(`endpoint must be a string, got ${typeName(endpoint)}`);
  } else if (endpointText === '') {
    issues.push('endpoint is empty');
  } else if (isSubscriberProtocol(protocol)) {
    const shapeIssue = ENDPOINT_CHECKS[protocol](endpointText);
    if (shapeIssue !== undefined) issues.push(shapeIssue);
  }

  if (issues.length > 0 || !isSubscriberProtocol(protocol)) {
    return { ok: false, issues: issues.map((issue) => `${label}: ${issue}`) };
  }
  return { ok: true, entry: { protocol, endpoint: endpointText }, label };
}

function isSubscriberProtocol(value: unknown): value is SubscriberProtocol {
  return SUBSCRIBER_PROTOCOLS.some((protocol) => protocol === value);
}

function entryName(index: number): string {
  return `${SUBSCRIBER_CONFIG_CONTEXT_KEY}[${index}]`;
}

/**
 * Names an entry in an error: its index, its protocol when that is printable, and the origin
 * (scheme, host, and port) of an http or https endpoint. Credentials, path, and query are never
 * shown, and neither is any other endpoint.
 */
function entryLabel(index: number, protocol: unknown, endpoint: unknown): string {
  const parts: string[] = [];
  if (typeof protocol === 'string' && PRINTABLE.test(protocol)) parts.push(protocol);
  const url = typeof endpoint === 'string' ? parseUrl(endpoint.trim()) : undefined;
  if (url !== undefined && (url.protocol === 'https:' || url.protocol === 'http:')) {
    parts.push(url.origin);
  }
  return parts.length > 0 ? `${entryName(index)} (${parts.join(', ')})` : entryName(index);
}

/** Parses a URL without throwing. Node's URL error carries the input, so it must not escape. */
function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // The parser message can quote the input, which can hold a credential, so it is not repeated.
    throw invalid([`the value is not valid JSON; expected ${EXPECTED}`]);
  }
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function invalid(issues: readonly string[]): Error {
  const header = `Invalid Subscriber_Config (context key ${SUBSCRIBER_CONFIG_CONTEXT_KEY}):`;
  return new Error([header, ...issues.map((issue) => `  - ${issue}`)].join('\n'));
}
