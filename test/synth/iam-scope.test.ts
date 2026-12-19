import { describe, expect, inject, it } from 'vitest';
import { loadAssembly, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/** Actions reserved for later specs. No deployed role may be granted them yet. */
const FORBIDDEN_ACTIONS = [
  'appconfig:StartConfigurationSession',
  'appconfig:GetLatestConfiguration',
  'cloudwatch:PutMetricData',
].map((action) => action.toLowerCase());

interface Statement {
  Effect?: string;
  Action?: string | string[];
}

interface PolicyDocument {
  Statement?: Statement | Statement[];
}

function statementsOf(document: unknown): Statement[] {
  const statement = (document as PolicyDocument | undefined)?.Statement;
  if (!statement) return [];
  return Array.isArray(statement) ? statement : [statement];
}

function allowedActions(statements: Statement[]): string[] {
  return statements
    .filter((s) => s.Effect === 'Allow')
    .flatMap((s) => (Array.isArray(s.Action) ? s.Action : s.Action ? [s.Action] : []))
    .filter((a): a is string => typeof a === 'string');
}

describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope (%s scenario)',
  (name) => {
    it('grants no AppConfig read or PutMetricData permission to any role policy', async () => {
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
