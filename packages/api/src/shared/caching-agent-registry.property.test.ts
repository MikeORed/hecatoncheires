import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AgentRegistryPort, AgentRegistryRecord } from '../ports/agent-registry.port.js';
import { CachingAgentRegistry } from './caching-agent-registry.js';

type Outcome = 'found' | 'null' | 'error';
type Op = { kind: 'lookup'; id: string; outcome: Outcome } | { kind: 'advance'; ms: number };

const TTL_MS = 5000;

function recordFor(id: string, serial: number): AgentRegistryRecord {
  return {
    agentId: `${id}-${serial}`,
    configName: 'cfg',
    roleName: 'role',
    profiles: [{ profileArn: `arn:${id}`, profileEntityId: id, modelId: 'm', label: 'l' }],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: 'active',
    breakerState: 'closed',
  };
}

const arbOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('lookup' as const),
    id: fc.constantFrom('p1', 'p2', 'p3'),
    outcome: fc.constantFrom<Outcome>('found', 'found', 'null', 'error'),
  }),
  fc.record({
    kind: fc.constant('advance' as const),
    ms: fc.oneof(
      fc.integer({ min: 0, max: TTL_MS * 2 }),
      fc.constantFrom(TTL_MS - 1, TTL_MS, TTL_MS + 1),
    ),
  }),
);

describe('CachingAgentRegistry properties', () => {
  /**
   * Property 17: Profile cache behavior
   * **Validates: Requirements 11.3, 11.4, 11.6, 11.8**
   */
  it('matches a model of TTL caching that never stores null or errors', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbOp, { maxLength: 60 }), async (ops) => {
        let currentOutcome: Outcome = 'found';
        let innerCalls = 0;
        const clock = { t: 1_000_000, nowMs: () => clock.t };
        const inner = {
          getByProfileEntityId: async (id: string) => {
            innerCalls++;
            if (currentOutcome === 'error') throw new Error('registry down');
            return currentOutcome === 'null' ? null : recordFor(id, innerCalls);
          },
        } as unknown as AgentRegistryPort;
        const cache = new CachingAgentRegistry(inner, clock, TTL_MS);

        // Oracle: id -> cached record and expiry time.
        const model = new Map<string, { record: AgentRegistryRecord; expiresAt: number }>();

        for (const op of ops) {
          if (op.kind === 'advance') {
            clock.t += op.ms;
            continue;
          }
          currentOutcome = op.outcome;
          const hit = model.get(op.id);
          const callsBefore = innerCalls;
          if (hit && clock.t < hit.expiresAt) {
            const result = await cache.getByProfileEntityId(op.id);
            expect(result).toBe(hit.record);
            expect(innerCalls).toBe(callsBefore);
            continue;
          }
          model.delete(op.id);
          if (op.outcome === 'error') {
            await expect(cache.getByProfileEntityId(op.id)).rejects.toThrow('registry down');
          } else if (op.outcome === 'null') {
            expect(await cache.getByProfileEntityId(op.id)).toBeNull();
          } else {
            const result = await cache.getByProfileEntityId(op.id);
            expect(result).toEqual(recordFor(op.id, innerCalls));
            model.set(op.id, {
              record: result as AgentRegistryRecord,
              expiresAt: clock.t + TTL_MS,
            });
          }
          expect(innerCalls).toBe(callsBefore + 1);
        }
      }),
      { numRuns: 200 },
    );
  });
});
