import type { GrantRecord } from '@hecaton/core';
import { describe, expect, it } from 'vitest';

import {
  findGroupOf,
  groupGrants,
  revokeImpact,
  shapeAllowsModelInvocation,
} from './grant-groups.js';

const NOW = new Date('2026-12-24T10:00:00.000Z');

function row(over: Partial<GrantRecord> = {}): GrantRecord {
  return {
    grantId: 'g-1',
    configName: 'alpha',
    shapeName: 'core-invocation',
    parameters: {},
    grantedAt: '2026-12-24T09:00:00.000Z',
    grantedBy: 'user:a',
    ...over,
  };
}

const s3 = (over: Partial<GrantRecord> = {}) =>
  row({
    grantId: 's3-1',
    shapeName: 's3-prefix-read',
    parameters: { bucketArn: 'arn:aws:s3:::b', prefix: 'p/' },
    ...over,
  });

describe('groupGrants', () => {
  it('folds legacy rows of one identity into one group, latest row shown', () => {
    const groups = groupGrants(
      [
        row({ grantId: 'g-2', grantedAt: '2026-12-24T09:05:00.000Z', grantedBy: 'script' }),
        row({ grantId: 'g-1', grantedAt: '2026-12-24T09:00:00.000Z' }),
        s3(),
      ],
      NOW,
    );
    expect(groups).toHaveLength(2);
    const core = groups[0];
    expect(core.shapeName).toBe('core-invocation');
    expect(core.rows.map((r) => r.grantId)).toEqual(['g-1', 'g-2']);
    expect(core.latest.grantedBy).toBe('script');
    expect(core.revokeGrantId).toBe('g-1');
  });

  it('keeps different parameters of one shape apart', () => {
    const groups = groupGrants(
      [s3(), s3({ grantId: 's3-2', parameters: { bucketArn: 'x', prefix: 'y' } })],
      NOW,
    );
    expect(groups).toHaveLength(2);
  });

  it('treats parameter order as the same identity', () => {
    const groups = groupGrants(
      [s3(), s3({ grantId: 's3-2', parameters: { prefix: 'p/', bucketArn: 'arn:aws:s3:::b' } })],
      NOW,
    );
    expect(groups).toHaveLength(1);
  });

  it('shows never when any row has no expiry, else the latest expiry', () => {
    const later = '2026-12-25T00:00:00.000Z';
    expect(
      groupGrants([row({ expiresAt: later }), row({ grantId: 'g-2' })], NOW)[0].expiresAt,
    ).toBeUndefined();
    expect(
      groupGrants(
        [row({ expiresAt: '2026-12-24T11:00:00.000Z' }), row({ grantId: 'g-2', expiresAt: later })],
        NOW,
      )[0].expiresAt,
    ).toBe(later);
  });

  it('is expired only when every row is past its expiry', () => {
    const past = '2026-12-24T09:30:00.000Z';
    expect(groupGrants([row({ expiresAt: past })], NOW)[0].expired).toBe(true);
    expect(groupGrants([row({ expiresAt: past }), row({ grantId: 'g-2' })], NOW)[0].expired).toBe(
      false,
    );
  });

  it('has no revoke target when no row has a grantId', () => {
    const { grantId: _g, ...noId } = row();
    expect(groupGrants([noId], NOW)[0].revokeGrantId).toBeUndefined();
  });
});

describe('revokeImpact', () => {
  it('flags model access and an empty policy when core-invocation is the only grant', () => {
    const groups = groupGrants([row(), row({ grantId: 'g-2' })], NOW);
    expect(revokeImpact(groups[0], groups)).toEqual({
      rowCount: 2,
      leavesNoGrants: true,
      removesModelAccess: true,
    });
  });

  it('flags model access but not an empty policy when another shape remains', () => {
    const groups = groupGrants([row(), s3()], NOW);
    const core = groups.find((g) => g.shapeName === 'core-invocation');
    if (core === undefined) throw new Error('missing');
    expect(revokeImpact(core, groups)).toEqual({
      rowCount: 1,
      leavesNoGrants: false,
      removesModelAccess: true,
    });
  });

  it('ignores expired groups when judging what remains', () => {
    const groups = groupGrants([s3(), row({ expiresAt: '2020-01-01T00:00:00.000Z' })], NOW);
    const target = groups.find((g) => g.shapeName === 's3-prefix-read');
    if (target === undefined) throw new Error('missing');
    expect(revokeImpact(target, groups).leavesNoGrants).toBe(true);
  });

  it('does not flag model access for a non-model shape', () => {
    const groups = groupGrants([row(), s3()], NOW);
    const target = groups.find((g) => g.shapeName === 's3-prefix-read');
    if (target === undefined) throw new Error('missing');
    expect(revokeImpact(target, groups).removesModelAccess).toBe(false);
  });
});

describe('shapeAllowsModelInvocation', () => {
  it('is true for core-invocation and false for s3-prefix-read and an unknown shape', () => {
    expect(shapeAllowsModelInvocation('core-invocation')).toBe(true);
    expect(shapeAllowsModelInvocation('s3-prefix-read')).toBe(false);
    expect(shapeAllowsModelInvocation('nope')).toBe(false);
  });
});

describe('findGroupOf', () => {
  it('finds the group of an identity already held, and nothing for a new one', () => {
    const groups = groupGrants([row()], NOW);
    expect(
      findGroupOf(groups, { configName: 'alpha', shapeName: 'core-invocation', parameters: {} }),
    ).toBe(groups[0]);
    expect(findGroupOf(groups, s3())).toBeUndefined();
  });
});
