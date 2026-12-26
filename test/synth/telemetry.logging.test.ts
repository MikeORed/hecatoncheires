import { describe, expect, inject, it } from 'vitest';
import {
  loadAssembly,
  SYNTH_SCENARIOS,
  type CloudFormationTemplate,
  type SynthScenario,
} from '../support/synth.js';

const LOGGING_ACTION = 'putModelInvocationLoggingConfiguration';

async function sharedTemplate(scenario: SynthScenario): Promise<CloudFormationTemplate> {
  const { stage } = SYNTH_SCENARIOS[scenario];
  const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
  const entry = Object.entries(assembly.templates).find(([name]) => name.endsWith('-SharedInfra'));
  if (!entry) throw new Error(`No shared infra stack in scenario ${scenario}`);
  return entry[1];
}

/** Resources that call the Bedrock logging API, found by the SDK action in their properties. */
function loggingResources(template: CloudFormationTemplate): string[] {
  return Object.entries(template.Resources ?? {})
    .filter(
      ([, r]) => r.Type === 'Custom::AWS' && JSON.stringify(r.Properties).includes(LOGGING_ACTION),
    )
    .map(([id]) => id);
}

function typesOf(template: CloudFormationTemplate, type: string): string[] {
  return Object.entries(template.Resources ?? {})
    .filter(([, r]) => r.Type === type)
    .map(([id]) => id);
}

function bedrockDeliveryRoles(template: CloudFormationTemplate): string[] {
  return Object.entries(template.Resources ?? {})
    .filter(
      ([, r]) =>
        r.Type === 'AWS::IAM::Role' &&
        JSON.stringify(r.Properties?.AssumeRolePolicyDocument).includes('bedrock.amazonaws.com'),
    )
    .map(([id]) => id);
}

describe('Bedrock logging switch', () => {
  it('default scenario creates the logging configuration custom resource', async () => {
    expect(loggingResources(await sharedTemplate('default'))).toHaveLength(1);
  });

  it('nologging scenario omits the logging configuration custom resource and keeps the pipeline', async () => {
    const template = await sharedTemplate('nologging');
    expect(loggingResources(template)).toEqual([]);
    expect(typesOf(template, 'AWS::Logs::SubscriptionFilter')).toHaveLength(1);
  });

  it.each(['default', 'nologging'] as const)(
    '%s scenario keeps the log group, overflow bucket, and delivery role',
    async (scenario) => {
      const template = await sharedTemplate(scenario);
      const logGroups = Object.values(template.Resources ?? {}).filter(
        (r) =>
          r.Type === 'AWS::Logs::LogGroup' &&
          String(JSON.stringify(r.Properties?.LogGroupName)).includes('/aws/bedrock/invocations/'),
      );
      expect(logGroups).toHaveLength(1);
      expect(typesOf(template, 'AWS::S3::Bucket').length).toBeGreaterThan(0);
      expect(bedrockDeliveryRoles(template).length).toBeGreaterThan(0);
    },
  );
});
