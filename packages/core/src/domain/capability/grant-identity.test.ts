import { describe, it, expect } from 'vitest';

import {
  dedupeGrants,
  grantIdentityKey,
  sameGrantIdentity,
  selectGrantsByIdentity,
} from './grant-identity.js';
import type { GrantRecord } from '../../types/index.js';

const id = (n: number): string => `0190d4a1-7e00-7000-8000-${n.toString(16).padStart(12, '0')}`;

const row = (overrides: Partial<GrantRecord> = {}): GrantRecord => ({
  grantId: id(1),
  configName: 'my-agent',
  shapeName: 's3-prefix-read',
  parameters: { bucketArn: 'arn:aws:s3:::my-bucket', prefix: 'data/' },
  grantedAt: '2024-01-01T00:00:00.000Z',
  grantedBy: 'admin',
  ...overrides,
});

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('grantIdentityKey', () => {
  it('is the JSON of configName, shapeName, and key-sorted parameter entries', () => {
    const key = grantIdentityKey({
      configName: 'my-agent',
      shapeName: 's3-prefix-read',
      parameters: { prefix: 'data/', bucketArn: 'arn:aws:s3:::my-bucket' },
    });
    expect(key).toBe(
      '["my-agent","s3-prefix-read",[["bucketArn","arn:aws:s3:::my-bucket"],["prefix","data/"]]]',
    );
  });

  it('is the same for every insertion order of the parameter keys', () => {
    const entries: [string, string][] = [
      ['prefix', 'data/'],
      ['bucketArn', 'arn:aws:s3:::my-bucket'],
      ['region', 'us-east-1'],
    ];
    const keys = permutations(entries).map((order) =>
      grantIdentityKey({
        configName: 'my-agent',
        shapeName: 's3-prefix-read',
        parameters: Object.fromEntries(order),
      }),
    );
    expect(keys).toHaveLength(6);
    expect(new Set(keys).size).toBe(1);
  });

  it('sorts parameter keys by UTF-16 code unit, not by locale collation', () => {
    const custom = (parameters: Record<string, string>) =>
      grantIdentityKey({ configName: 'my-agent', shapeName: 'custom', parameters });

    // Code-unit order puts uppercase 'R' before lowercase 'b'; locale collation does not.
    expect(custom({ bucketArn: 'b', Region: 'r' })).toBe(
      '["my-agent","custom",[["Region","r"],["bucketArn","b"]]]',
    );

    // U+00E9 and U+0065 U+0301 are different strings that localeCompare ranks as equal, which
    // would leave their order to insertion order.
    const composed = '\u00e9';
    const decomposed = 'e\u0301';
    expect(custom({ [composed]: '1', [decomposed]: '2' })).toBe(
      custom({ [decomposed]: '2', [composed]: '1' }),
    );
  });

  it('differs when configName, shapeName, a parameter key, or a parameter value differs', () => {
    const variants = [
      row(),
      row({ configName: 'other-agent' }),
      row({ shapeName: 's3-prefix-write' }),
      row({ parameters: { bucketArn: 'arn:aws:s3:::my-bucket', prefix: 'logs/' } }),
      row({ parameters: { bucketArn: 'arn:aws:s3:::my-bucket' } }),
      row({ parameters: { bucketArn: 'arn:aws:s3:::my-bucket', prefix: 'data/', note: 'x' } }),
      // A value that contains JSON syntax cannot imitate another entry.
      row({ parameters: { bucketArn: 'arn:aws:s3:::my-bucket"],["prefix","data/' } }),
    ];
    const keys = variants.map(grantIdentityKey);
    expect(new Set(keys).size).toBe(variants.length);
  });
});

describe('sameGrantIdentity', () => {
  it('ignores grantId, grantedAt, grantedBy, expiresAt, and parameter key order', () => {
    const legacy = row({
      grantId: id(2),
      parameters: { prefix: 'data/', bucketArn: 'arn:aws:s3:::my-bucket' },
      grantedAt: '2024-02-01T00:00:00.000Z',
      grantedBy: 'other-admin',
      expiresAt: '2024-03-01T00:00:00.000Z',
    });
    expect(sameGrantIdentity(row(), legacy)).toBe(true);
  });

  it('is false when the parameters differ', () => {
    const other = row({ parameters: { bucketArn: 'arn:aws:s3:::my-bucket', prefix: 'logs/' } });
    expect(sameGrantIdentity(row(), other)).toBe(false);
  });
});

describe('selectGrantsByIdentity', () => {
  it('returns every row with the chosen identity in input order and no other row', () => {
    const first = row({ grantId: id(1) });
    const otherShape = row({ grantId: id(2), shapeName: 's3-prefix-write' });
    const second = row({
      grantId: id(3),
      parameters: { prefix: 'data/', bucketArn: 'arn:aws:s3:::my-bucket' },
    });
    const otherConfig = row({ grantId: id(4), configName: 'other-agent' });

    const selected = selectGrantsByIdentity([first, otherShape, second, otherConfig], second);

    expect(selected).toHaveLength(2);
    expect(selected[0]).toBe(first);
    expect(selected[1]).toBe(second);
  });

  it('takes an identity that is not a ledger row and returns no rows when none match', () => {
    const chosen = { configName: 'my-agent', shapeName: 'core-invocation', parameters: {} };
    expect(selectGrantsByIdentity([row()], chosen)).toEqual([]);
  });
});

describe('dedupeGrants', () => {
  it('keeps the earliest row of each identity at the position of its first occurrence', () => {
    const late = row({ grantId: id(1), grantedAt: '2024-03-01T00:00:00.000Z' });
    const other = row({ grantId: id(2), shapeName: 's3-prefix-write' });
    const earliest = row({
      grantId: id(3),
      parameters: { prefix: 'data/', bucketArn: 'arn:aws:s3:::my-bucket' },
      grantedAt: '2024-01-15T00:00:00.000Z',
    });
    const middle = row({ grantId: id(4), grantedAt: '2024-02-01T00:00:00.000Z' });

    const kept = dedupeGrants([late, other, earliest, middle]);

    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(earliest);
    expect(kept[1]).toBe(other);
  });

  it('returns a list without duplicates in its original order', () => {
    const rows = [
      row({ grantId: id(3) }),
      row({ grantId: id(1), shapeName: 's3-prefix-write' }),
      row({ grantId: id(2), configName: 'other-agent' }),
    ];
    expect(dedupeGrants(rows)).toEqual(rows);
  });

  it('compares grantedAt as instants, not as strings', () => {
    // As strings '...00.500Z' sorts before '...00Z'; as instants it is 500 ms later.
    const whole = row({ grantId: id(2), grantedAt: '2024-01-01T00:00:00Z' });
    const fraction = row({ grantId: id(1), grantedAt: '2024-01-01T00:00:00.500Z' });
    expect(dedupeGrants([fraction, whole])).toEqual([whole]);
  });

  it('keeps the lowest grantId when grantedAt is the same instant', () => {
    const high = row({ grantId: id(11), grantedAt: '2024-01-01T00:00:00Z' });
    const low = row({ grantId: id(10), grantedAt: '2024-01-01T00:00:00.000Z' });
    expect(dedupeGrants([high, low])).toEqual([low]);
  });

  it('ranks an unparseable grantedAt and a missing grantId after the others', () => {
    const unparseable = row({ grantId: id(1), grantedAt: 'not-a-date' });
    const withoutId = row({ grantId: undefined });
    const withId = row({ grantId: id(9) });
    expect(dedupeGrants([unparseable, withoutId, withId])).toEqual([withId]);
  });
});
