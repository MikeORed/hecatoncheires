import { NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import { actionsOf, roleStatements } from '../support/iam-statements.js';
import { loadAssembly, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/**
 * Role-drift Lambda role: exactly config:PutEvaluations and events:PutEvents. An extra action,
 * such as sns:Publish or any iam: action, fails the test.
 */
describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope of the role-drift Lambda role (%s scenario)',
  (scenario) => {
    it('holds exactly config:PutEvaluations and events:PutEvents', async () => {
      const { stage } = SYNTH_SCENARIOS[scenario];
      const naming = new NamingGenerator(stage);
      const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
      const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
      if (!resources) throw new Error('No SharedInfra template');

      const fn = Object.values(resources).find(
        (r) =>
          r.Type === 'AWS::Lambda::Function' &&
          r.Properties?.FunctionName === naming.roleDriftLambdaName(),
      );
      const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!roleId) throw new Error('No role for the role-drift Lambda');

      const statements = roleStatements(resources, roleId);
      expect(statements.length).toBeGreaterThan(0);
      const actions = [...new Set(statements.flatMap((s) => actionsOf(s)))].sort();
      expect(actions).toEqual(['config:PutEvaluations', 'events:PutEvents']);
    });
  },
);
