import { describe, expect, it } from 'vitest';
import { TELEMETRY_LIMITS } from '@hecaton/core';
import type { AgentRegistryPort, AgentRegistryRecord } from '../ports/agent-registry.port.js';
import { CachingAgentRegistry } from './caching-agent-registry.js';

const record: AgentRegistryRecord = {
  agentId: 'a1',
  configName: 'cfg',
  roleName: 'role',
  profiles: [{ profileArn: 'arn', profileEntityId: 'p1', modelId: 'm', label: 'l' }],
  agentType: 'agentcore-managed',
  guardrailId: 'g',
  status: 'active',
  breakerState: 'closed',
};

function setup(results: Array<AgentRegistryRecord | null | Error>) {
  let calls = 0;
  const inner = {
    getByProfileEntityId: async () => {
      const r = results[Math.min(calls++, results.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as AgentRegistryPort;
  const clock = { t: 1000, nowMs: () => clock.t };
  const ttl = TELEMETRY_LIMITS.profileCacheTtlMs;
  return { cache: new CachingAgentRegistry(inner, clock, ttl), clock, ttl, calls: () => calls };
}

describe('CachingAgentRegistry', () => {
  it('serves a record from cache within the TTL', async () => {
    const s = setup([record]);
    await s.cache.getByProfileEntityId('p1');
    s.clock.t += s.ttl - 1;
    expect(await s.cache.getByProfileEntityId('p1')).toBe(record);
    expect(s.calls()).toBe(1);
  });

  it('refetches once the TTL has elapsed', async () => {
    const s = setup([record]);
    await s.cache.getByProfileEntityId('p1');
    s.clock.t += s.ttl;
    await s.cache.getByProfileEntityId('p1');
    expect(s.calls()).toBe(2);
  });

  it('keys entries by lookup value', async () => {
    const s = setup([record]);
    await s.cache.getByProfileEntityId('p1');
    await s.cache.getByProfileEntityId('p2');
    expect(s.calls()).toBe(2);
  });

  it('does not cache null results', async () => {
    const s = setup([null, record]);
    expect(await s.cache.getByProfileEntityId('p1')).toBeNull();
    expect(await s.cache.getByProfileEntityId('p1')).toBe(record);
    expect(s.calls()).toBe(2);
  });

  it('does not cache errors and propagates them', async () => {
    const s = setup([new Error('boom'), record]);
    await expect(s.cache.getByProfileEntityId('p1')).rejects.toThrow('boom');
    expect(await s.cache.getByProfileEntityId('p1')).toBe(record);
    expect(s.calls()).toBe(2);
  });
});
