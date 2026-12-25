// Feature: agentcore-runtime-keystone, Property 4: A bad contract names the variable and hides its value
// **Validates: Requirements 6.4**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { contractArb, envOf } from './arbitraries.js';
import { parseContract } from './contract.js';

const secretArb = fc.stringMatching(/^[a-z0-9]{12,20}$/).map((s) => `zz${s}`);

/** Per variable: environments with the variable removed or set to an invalid value. */
const breakers: ReadonlyArray<readonly [string, (secret: string) => Array<string | undefined>]> = [
  ['AGENT_CONFIG_NAME', () => [undefined, '']],
  ['AGENT_MODEL_PROFILES', (s) => [undefined, '', `{${s}`, `["${s}"]`, '{}', `{"a":"${s}","b":7}`]],
  ['AGENT_DEFAULT_PROFILE', (s) => [undefined, '', s]],
  ['AGENT_GUARDRAIL_IDENTIFIER', () => [undefined, '']],
  ['AGENT_GUARDRAIL_VERSION', (s) => [undefined, '', s, `v${s}`, '0']],
  ['AGENT_MAX_OUTPUT_TOKENS', (s) => [undefined, '', s, '0', '4097', `1.5${s}`, '-3']],
  ['AGENT_SYSTEM_PROMPT', () => [undefined, '']],
];

describe('Property 4: a bad contract names the variable and hides its value', () => {
  it('accepts the unbroken environment', () => {
    fc.assert(
      fc.property(contractArb, (contract) => {
        expect(parseContract(envOf(contract))).toEqual({ ok: true, contract });
      }),
      { numRuns: 100 },
    );
  });

  it('fails on one broken variable, names it, and never echoes the value', () => {
    fc.assert(
      fc.property(
        contractArb,
        secretArb,
        fc.nat(breakers.length - 1),
        fc.nat(),
        (contract, secret, index, pick) => {
          const [variable, make] = breakers[index] as (typeof breakers)[number];
          const candidates = make(secret);
          const bad = candidates[pick % candidates.length];
          const env: Record<string, string | undefined> = { ...envOf(contract) };
          if (bad === undefined) delete env[variable];
          else env[variable] = bad;

          const result = parseContract(env);
          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.variable).toBe(variable);
          expect(JSON.stringify(result)).not.toContain(secret);
          expect(result.reason).not.toContain(secret);
        },
      ),
      { numRuns: 200 },
    );
  });
});
