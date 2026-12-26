// Feature: agentcore-runtime-keystone, Property 3: The Agent_Contract round-trips
// **Validates: Requirements 6.3, 3.8**
//
// The platform serializer and the agent parser share no code. Both sources are imported by
// relative path: the `@hecaton/cdk` barrel resolves to built output in the contract project.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

// The sources sit outside this project's rootDir, so they load by URL at run time and carry
// local types. `@hecaton/cdk` resolves to built output here, which a contract test must not need.
interface AgentContract {
  readonly configName: string;
  readonly profiles: Readonly<Record<string, string>>;
  readonly defaultProfile: string;
  readonly guardrailIdentifier: string;
  readonly guardrailVersion: string;
  readonly maxOutputTokens: number;
  readonly systemPrompt: string;
}
interface PlatformSide {
  readonly AGENT_CONTRACT_VARIABLES: readonly string[];
  readonly toAgentContractEnv: (contract: AgentContract) => Record<string, string>;
}
interface AgentSide {
  readonly parseContract: (
    env: Record<string, string | undefined>,
  ) => { ok: true; contract: AgentContract } | { ok: false; variable: string; reason: string };
}

const platformUrl = new URL('../../packages/cdk/lib/config/agent-contract.ts', import.meta.url);
const agentUrl = new URL(
  '../../packages/examples/agents/runtime-strands/src/contract.ts',
  import.meta.url,
);
const { AGENT_CONTRACT_VARIABLES, toAgentContractEnv } = (await import(
  platformUrl.href
)) as PlatformSide;
const { parseContract } = (await import(agentUrl.href)) as AgentSide;
const labelArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
const idArb = fc.stringMatching(/^[a-z0-9]{8,12}$/);

const contractArb: fc.Arbitrary<AgentContract> = fc
  .record({
    configName: fc.stringMatching(/^[a-z][a-z0-9-]{0,30}$/),
    profiles: fc.dictionary(
      labelArb,
      idArb.map(
        (id) => `arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/${id}`,
      ),
      { minKeys: 1, maxKeys: 4 },
    ),
    guardrailId: idArb,
    guardrailVersion: fc.oneof(fc.constant('DRAFT'), fc.integer({ min: 1, max: 99 }).map(String)),
    maxOutputTokens: fc.integer({ min: 1, max: 4096 }),
    systemPrompt: fc.string({ minLength: 1, maxLength: 200 }),
    pick: fc.nat(),
  })
  .map((v) => {
    const labels = Object.keys(v.profiles);
    return {
      configName: v.configName,
      profiles: v.profiles,
      defaultProfile: labels[v.pick % labels.length] as string,
      guardrailIdentifier: `arn:aws:bedrock:us-east-1:123456789012:guardrail/${v.guardrailId}`,
      guardrailVersion: v.guardrailVersion,
      maxOutputTokens: v.maxOutputTokens,
      systemPrompt: v.systemPrompt,
    };
  });

describe('Property 3: the Agent_Contract round-trips', () => {
  it('parses what the platform serializes, and the keys are the contract variables', () => {
    fc.assert(
      fc.property(contractArb, (contract) => {
        const env = toAgentContractEnv(contract);
        expect(Object.keys(env)).toEqual([...AGENT_CONTRACT_VARIABLES]);
        expect(parseContract(env)).toEqual({ ok: true, contract });
      }),
      { numRuns: 200 },
    );
  });
});
