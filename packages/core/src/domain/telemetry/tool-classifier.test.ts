import { describe, expect, it } from 'vitest';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';
import { classifyTool, classifyTools, matchToolPattern } from './tool-classifier.js';

const notify = (pattern: string): ResolvedCatalogEntry => ({ pattern, action: 'notify' });
const trip = (pattern: string): ResolvedCatalogEntry => ({ pattern, action: 'trip' });

describe('matchToolPattern', () => {
  it('matches an exact name only', () => {
    expect(matchToolPattern('send_email', 'send_email')).toBe(true);
    expect(matchToolPattern('send_email', 'send_email2')).toBe(false);
    expect(matchToolPattern('send_email', 'send_emai')).toBe(false);
  });

  it('matches a prefix', () => {
    expect(matchToolPattern('db_*', 'db_write')).toBe(true);
    expect(matchToolPattern('db_*', 'db_')).toBe(true);
    expect(matchToolPattern('db_*', 'xdb_write')).toBe(false);
  });

  it('matches a suffix', () => {
    expect(matchToolPattern('*_delete', 'user_delete')).toBe(true);
    expect(matchToolPattern('*_delete', 'user_delete_all')).toBe(false);
  });

  it('matches a middle star', () => {
    expect(matchToolPattern('a*z', 'az')).toBe(true);
    expect(matchToolPattern('a*z', 'abcz')).toBe(true);
    expect(matchToolPattern('a*z', 'abc')).toBe(false);
    expect(matchToolPattern('a*b*c', 'aXbYbZc')).toBe(true);
  });

  it('treats consecutive stars as one', () => {
    expect(matchToolPattern('a**b', 'ab')).toBe(true);
    expect(matchToolPattern('a***b', 'axyb')).toBe(true);
    expect(matchToolPattern('a**b', 'ac')).toBe(false);
  });

  it('matches everything, including the empty name, with only stars', () => {
    expect(matchToolPattern('*', 'anything')).toBe(true);
    expect(matchToolPattern('*', '')).toBe(true);
    expect(matchToolPattern('***', 'x')).toBe(true);
  });

  it('takes regular-expression characters literally', () => {
    expect(matchToolPattern('a.c', 'abc')).toBe(false);
    expect(matchToolPattern('a.c', 'a.c')).toBe(true);
    expect(matchToolPattern('a?c', 'ac')).toBe(false);
    expect(matchToolPattern('[ab]', 'a')).toBe(false);
    expect(matchToolPattern('[ab]', '[ab]')).toBe(true);
    expect(matchToolPattern('(x)+^$|\\', '(x)+^$|\\')).toBe(true);
    expect(matchToolPattern('a+', 'aaa')).toBe(false);
  });

  it('is case sensitive', () => {
    expect(matchToolPattern('Send', 'send')).toBe(false);
    expect(matchToolPattern('s*D', 'send')).toBe(false);
  });

  it('stays fast for 30 stars against a 5,000-character non-matching name', () => {
    const pattern = 'a*'.repeat(30) + 'b';
    const name = 'a'.repeat(5000);
    const start = performance.now();
    expect(matchToolPattern(pattern, name)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);

    const stars = '*'.repeat(30) + 'x';
    const start2 = performance.now();
    expect(matchToolPattern(stars, 'a'.repeat(5000))).toBe(false);
    expect(performance.now() - start2).toBeLessThan(500);
  });
});

describe('classifyTool', () => {
  it('returns null when nothing matches', () => {
    expect(classifyTool('read', [notify('write'), trip('delete')])).toBeNull();
    expect(classifyTool('read', [])).toBeNull();
  });

  it('lets trip win over notify regardless of order', () => {
    expect(classifyTool('send', [notify('send'), trip('s*')])).toBe('trip');
    expect(classifyTool('send', [trip('s*'), notify('send')])).toBe('trip');
    expect(classifyTool('send', [notify('send')])).toBe('notify');
  });
});

describe('classifyTools', () => {
  it('counts a name used twice twice, one action per entry', () => {
    const catalog = [notify('send'), trip('send*'), notify('read')];
    expect(classifyTools(['send', 'send', 'read', 'other'], catalog)).toEqual({
      notifyToolCount: 1,
      tripToolCount: 2,
    });
  });

  it('returns zero counts for an empty list or catalog', () => {
    expect(classifyTools([], [trip('*')])).toEqual({ notifyToolCount: 0, tripToolCount: 0 });
    expect(classifyTools(['a'], [])).toEqual({ notifyToolCount: 0, tripToolCount: 0 });
  });
});
