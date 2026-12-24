import { describe, expect, it } from 'vitest';
import { NamingGenerator } from '../../constants/naming.js';
import { evaluateRoleCompliance } from './role-compliance.js';

const stage = 'dev';
const naming = new NamingGenerator(stage);
const configName = 'my-agent';
const roleName = naming.roleName(configName);
const goodTags = naming.agentTags(configName, { agentType: 'openclaw' });
const boundary = `arn:aws:iam::123456789012:policy/${naming.agentBoundaryPolicyName(configName)}`;
const key = (suffix: string): string => `${naming.projectFullName}:${suffix}`;

const evaluate = (
  over: Partial<Parameters<typeof evaluateRoleCompliance>[0]> = {},
): ReturnType<typeof evaluateRoleCompliance> =>
  evaluateRoleCompliance({
    stage,
    roleName,
    tags: goodTags,
    permissionsBoundaryArn: boundary,
    ...over,
  });

const without = (k: string): Record<string, string> => {
  const copy = { ...goodTags };
  delete copy[k];
  return copy;
};

describe('evaluateRoleCompliance', () => {
  it('reports a compliant role', () => {
    expect(evaluate()).toEqual({ result: 'COMPLIANT', configName, findings: [] });
  });

  it.each(['managed', 'stage', 'config', 'agent-type'])('flags missing tag %s', (suffix) => {
    const verdict = evaluate({ tags: without(key(suffix)) });
    expect(verdict.result).toBe('NON_COMPLIANT');
    expect(verdict.findings).toEqual([{ code: 'missing-tag', tagKey: key(suffix) }]);
  });

  it.each(['managed', 'stage', 'config', 'agent-type'])('flags wrong value of %s', (suffix) => {
    const verdict = evaluate({ tags: { ...goodTags, [key(suffix)]: 'wrong' } });
    expect(verdict.result).toBe('NON_COMPLIANT');
    expect(verdict.findings).toEqual([{ code: 'wrong-tag-value', tagKey: key(suffix) }]);
  });

  it.each([undefined, ''])('flags a missing boundary (%s)', (permissionsBoundaryArn) => {
    const verdict = evaluate({ permissionsBoundaryArn });
    expect(verdict.result).toBe('NON_COMPLIANT');
    expect(verdict.findings).toEqual([{ code: 'missing-boundary' }]);
  });

  it('accepts the boundary of the config under any partition and account', () => {
    const arn = `arn:aws-us-gov:iam::999999999999:policy/${naming.agentBoundaryPolicyName(configName)}`;
    expect(evaluate({ permissionsBoundaryArn: arn }).result).toBe('COMPLIANT');
  });

  it.each([
    'arn:aws:iam::123456789012:policy/boundary',
    `arn:aws:iam::123456789012:policy/${naming.agentBoundaryPolicyName('other')}`,
    'not-an-arn',
    naming.agentBoundaryPolicyName(configName),
    `arn:aws:iam::123456789012:policy/path/${naming.agentBoundaryPolicyName(configName)}`,
  ])('flags a wrong boundary (%s)', (permissionsBoundaryArn) => {
    const verdict = evaluate({ permissionsBoundaryArn });
    expect(verdict.result).toBe('NON_COMPLIANT');
    expect(verdict.findings).toEqual([{ code: 'wrong-boundary' }]);
  });

  it('orders findings by tag vocabulary, then boundary', () => {
    const verdict = evaluate({ tags: {}, permissionsBoundaryArn: undefined });
    expect(verdict.findings.map((f) => ('tagKey' in f ? f.tagKey : f.code))).toEqual([
      ...Object.keys(goodTags),
      'missing-boundary',
    ]);
  });

  it('is NOT_APPLICABLE for a shared-stack role name', () => {
    const verdict = evaluate({ roleName: `hecaton-${stage}-platform-role`, tags: {} });
    expect(verdict).toEqual({ result: 'NOT_APPLICABLE', findings: [] });
  });

  it('is NOT_APPLICABLE for a role of another stage', () => {
    const other = new NamingGenerator('prod').roleName(configName);
    const verdict = evaluate({ roleName: other, tags: {}, permissionsBoundaryArn: undefined });
    expect(verdict).toEqual({ result: 'NOT_APPLICABLE', findings: [] });
  });
});
