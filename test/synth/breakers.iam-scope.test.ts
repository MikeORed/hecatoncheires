import { NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import { actionsOf, roleStatements } from '../support/iam-statements.js';
import { loadAssembly, SYNTH_SCENARIOS } from '../support/synth.js';

/**
 * Re-arm, breaker state and expiry sweep roles. cloudwatch:DescribeAlarms on * belongs to the
 * re-arm and state roles only, and no deployed role holds another CloudWatch read action.
 */
const DESCRIBE_ALARMS = 'cloudwatch:describealarms';
const CLOUDWATCH_READ = /^cloudwatch:(\*|describe|get|list|batchget)/i;

describe('IAM scope of the re-arm, state and sweep roles (default scenario)', () => {
  it('limits cloudwatch:DescribeAlarms to the re-arm and state roles, on * only', async () => {
    const { stage } = SYNTH_SCENARIOS.default;
    const naming = new NamingGenerator(stage);
    const assembly = await loadAssembly(stage, inject('synthOutdirs').default);
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
    if (!resources) throw new Error('No SharedInfra template');

    const roleIdOf = (handler: string): string => {
      const fn = Object.values(resources).find(
        (r) =>
          r.Type === 'AWS::Lambda::Function' &&
          r.Properties?.FunctionName === naming.lambdaName(handler),
      );
      const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!roleId) throw new Error('No role for ' + handler);
      return roleId;
    };

    const withDescribe = ['rearm-breaker', 'query-breaker-state'].map(roleIdOf);
    const sweepRole = roleIdOf('expire-grants');
    // Three distinct roles, so a shared role cannot hide a broader grant.
    expect(new Set([...withDescribe, sweepRole]).size).toBe(3);

    const violations: string[] = [];
    let describeHolders = 0;
    for (const [roleId, role] of Object.entries(resources)) {
      if (role.Type !== 'AWS::IAM::Role') continue;
      for (const statement of roleStatements(resources, roleId)) {
        for (const action of actionsOf(statement)) {
          if (!CLOUDWATCH_READ.test(action)) continue;
          const allowed = withDescribe.includes(roleId) && action.toLowerCase() === DESCRIBE_ALARMS;
          if (!allowed || statement.Resource !== '*') {
            violations.push(roleId + ': ' + action + ' on ' + JSON.stringify(statement.Resource));
          } else {
            describeHolders += 1;
          }
        }
      }
    }
    expect(violations).toEqual([]);
    expect(describeHolders).toBe(2);
    // Each of the three roles holds some policy, so the checks above are not vacuous.
    for (const roleId of [...withDescribe, sweepRole]) {
      expect(roleStatements(resources, roleId).length, roleId).toBeGreaterThan(0);
    }
  });
});
