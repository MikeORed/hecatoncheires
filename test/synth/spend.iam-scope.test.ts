import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NamingGenerator } from '@hecaton/core';
import { afterAll, describe, expect, it } from 'vitest';
import { actionsOf, putMetricDataViolations, roleStatements } from '../support/iam-statements.js';
import { SYNTH_SCENARIOS, synthesize } from '../support/synth.js';

/**
 * Budget_Tripper role: present only when `spendBudgetUsd` is set. It holds the registry read and
 * update, `iam:PutRolePolicy` on the stage's agent roles, `events:PutEvents` and
 * `cloudwatch:PutMetricData` in the platform namespace, and nothing else.
 */
describe('IAM scope of the Budget_Tripper role (spendBudgetUsd set)', () => {
  const outdirs: string[] = [];
  afterAll(async () => {
    for (const dir of outdirs) await rm(dir, { recursive: true, force: true });
  });

  it('holds exactly the registry, PutRolePolicy, PutEvents and namespaced PutMetricData grants', async () => {
    const { stage } = SYNTH_SCENARIOS.default;
    const naming = new NamingGenerator(stage);
    const outdir = await mkdtemp(join(tmpdir(), 'hecaton-synth-budget-iam-'));
    outdirs.push(outdir);
    const assembly = await synthesize({ stage, outdir, context: { spendBudgetUsd: '3' } });
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
    if (!resources) throw new Error('No SharedInfra template');

    const fn = Object.values(resources).find(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.lambdaName('budget-trip'),
    );
    const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
      'Fn::GetAtt'
    ]?.[0];
    if (!roleId) throw new Error('No role for the budget-trip Lambda');

    const statements = roleStatements(resources, roleId);
    const actions = [...new Set(statements.flatMap((s) => actionsOf(s)))].sort();
    expect(actions).toEqual([
      'cloudwatch:PutMetricData',
      'dynamodb:GetItem',
      'dynamodb:Query',
      'dynamodb:UpdateItem',
      'events:PutEvents',
      'iam:PutRolePolicy',
    ]);
    expect(putMetricDataViolations(statements)).toEqual([]);

    const putRolePolicy = statements.filter((s) => actionsOf(s).includes('iam:PutRolePolicy'));
    expect(putRolePolicy).toHaveLength(1);
    expect(JSON.stringify(putRolePolicy[0]?.Resource)).toContain(
      `role/hecaton-${stage}-*-agent-role`,
    );
    // No wildcard resource except PutMetricData, which has no resource-level scope.
    const wildcard = statements.filter((s) => s.Resource === '*').flatMap((s) => actionsOf(s));
    expect(wildcard).toEqual(['cloudwatch:PutMetricData']);

    // The account-wide-budget Lambda is also a known principal of the drift Lambda.
    const drift = Object.values(resources).find(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.driftDetectionLambdaName(),
    );
    expect(JSON.stringify(drift?.Properties?.Environment)).toContain(roleId);
  });
});
