import { describe, it, expect } from 'vitest';
import { ActorSchema, formatActor } from './actor.js';

describe('formatActor', () => {
  it('formats a user and a machine', () => {
    expect(formatActor({ kind: 'user', sub: 'abc' })).toBe('user:abc');
    expect(formatActor({ kind: 'machine', sub: 'client1' })).toBe('machine:client1');
  });

  it('never includes the username', () => {
    expect(formatActor({ kind: 'user', sub: 'abc', username: 'a@b.test' })).toBe('user:abc');
  });
});

describe('ActorSchema', () => {
  it('rejects an empty sub and an unknown kind', () => {
    expect(ActorSchema.safeParse({ kind: 'user', sub: '' }).success).toBe(false);
    expect(ActorSchema.safeParse({ kind: 'robot', sub: 'x' }).success).toBe(false);
  });
});
