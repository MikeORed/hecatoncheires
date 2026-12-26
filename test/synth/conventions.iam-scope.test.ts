import { describe, expect, inject, it } from 'vitest';
import {
  allowedActions,
  putMetricDataViolations,
  statementsOf,
} from '../support/iam-statements.js';
import { loadAssembly, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/** AppConfig read actions. No deployed role may hold them: the Runtime_Tunables have no reader. */
const FORBIDDEN_ACTIONS = [
  'appconfig:StartConfigurationSession',
  'appconfig:GetLatestConfiguration',
].map((action) => action.toLowerCase());

describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope (%s scenario)',
  (name) => {
    it('grants no AppConfig read permission and PutMetricData only for the namespace', async () => {
      const assembly = await loadAssembly(
        SYNTH_SCENARIOS[name].stage,
        inject('synthOutdirs')[name],
      );

      let inspectedPolicies = 0;
      const violations: string[] = [];

      for (const [stackName, template] of Object.entries(assembly.templates)) {
        for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
          const props = resource.Properties ?? {};
          const documents: unknown[] = [];
          if (resource.Type === 'AWS::IAM::Policy' || resource.Type === 'AWS::IAM::ManagedPolicy') {
            documents.push(props.PolicyDocument);
          } else if (resource.Type === 'AWS::IAM::Role') {
            documents.push(props.AssumeRolePolicyDocument);
            const inline = props.Policies as { PolicyDocument?: unknown }[] | undefined;
            for (const policy of inline ?? []) documents.push(policy.PolicyDocument);
          } else {
            continue;
          }
          for (const document of documents) {
            inspectedPolicies += 1;
            for (const action of putMetricDataViolations(statementsOf(document))) {
              violations.push(`${stackName}/${logicalId}: unconditioned ${action}`);
            }
            for (const action of allowedActions(statementsOf(document))) {
              if (FORBIDDEN_ACTIONS.includes(action.toLowerCase())) {
                violations.push(`${stackName}/${logicalId}: ${action}`);
              }
            }
          }
        }
      }

      // Guard against a vacuous pass if the inspection ever stops finding policies.
      expect(inspectedPolicies).toBeGreaterThan(0);
      expect(violations).toEqual([]);
    });
  },
);
