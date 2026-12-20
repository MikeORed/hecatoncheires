import type { AgentRegistryPort, AgentRegistryRecord } from '../ports/agent-registry.port.js';

interface CacheEntry {
  record: AgentRegistryRecord;
  expiresAtMs: number;
}

/**
 * TTL cache decorator over `getByProfileEntityId`. Only found records are cached;
 * `null` results and thrown errors always pass through to the next lookup.
 */
export class CachingAgentRegistry implements Pick<AgentRegistryPort, 'getByProfileEntityId'> {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly inner: AgentRegistryPort,
    private readonly clock: { nowMs(): number },
    private readonly ttlMs: number,
  ) {}

  async getByProfileEntityId(id: string): Promise<AgentRegistryRecord | null> {
    const now = this.clock.nowMs();
    const cached = this.entries.get(id);
    if (cached) {
      if (now < cached.expiresAtMs) return cached.record;
      this.entries.delete(id);
    }
    const record = await this.inner.getByProfileEntityId(id);
    if (record !== null) {
      this.entries.set(id, { record, expiresAtMs: this.clock.nowMs() + this.ttlMs });
    }
    return record;
  }
}
