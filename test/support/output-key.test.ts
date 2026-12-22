import { describe, expect, inject, it } from 'vitest';
import { cfnOutputKey } from './output-key.js';
import { loadAssembly, SYNTH_SCENARIOS } from './synth.js';

describe('cfnOutputKey', () => {
  it.each([
    ['HarnessArn', 'HarnessArn'],
    ['ProfileEntityId-default', 'ProfileEntityIddefault'],
    ['ProfileEntityId-fast-model', 'ProfileEntityIdfastmodel'],
    ['a_b.c d', 'abcd'],
    ['', ''],
  ])('maps %j to %j', (id, expected) => {
    expect(cfnOutputKey(id)).toBe(expected);
  });

  it('matches the output key of a hyphenated id in the real agent stack template', async () => {
    const assembly = await loadAssembly(
      SYNTH_SCENARIOS.default.stage,
      inject('synthOutdirs').default,
    );
    const agentTemplate = Object.entries(assembly.templates).find(([name]) =>
      name.includes('-AgentConfig-'),
    )?.[1];
    expect(agentTemplate).toBeDefined();
    // The seed binding label is `default`; the construct id is `ProfileEntityId-${label}`.
    const key = cfnOutputKey('ProfileEntityId-default');
    expect(key).toBe('ProfileEntityIddefault');
    expect(Object.keys(agentTemplate?.Outputs ?? {})).toContain(key);
  });
});
