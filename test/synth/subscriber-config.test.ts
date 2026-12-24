import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import {
  loadAssembly,
  SYNTH_SCENARIOS,
  synthesize,
  type CloudFormationTemplate,
  type SynthAssembly,
  type SynthScenario,
} from '../support/synth.js';

/**
 * Subscriber_Config through the CDK app entry point (Requirements 21.4, 21.5, 21.7, 21.8).
 *
 * `composeStage` reads the `notificationSubscribers` context value. These tests pass it the way
 * `cdk synth -c notificationSubscribers=...` does: as a string that holds a JSON array.
 */

const STAGE = 'synthsub';
const SHARED_STACK = new NamingGenerator(STAGE).stackName('SharedInfra');
const EMAIL = { protocol: 'email', endpoint: 'ops@example.com' };

function resourceIds(template: CloudFormationTemplate, type: string): string[] {
  return Object.entries(template.Resources ?? {})
    .filter(([, resource]) => resource.Type === type)
    .map(([id]) => id);
}

/** Runs the app with a `notificationSubscribers` value. The output directory is always removed. */
async function synthWithSubscribers(value: string): Promise<SynthAssembly> {
  const outdir = await mkdtemp(join(tmpdir(), 'hecaton-synth-subscribers-'));
  try {
    return await synthesize({ stage: STAGE, outdir, context: { notificationSubscribers: value } });
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
}

describe('Subscriber_Config context value', () => {
  it.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
    'the %s scenario sets no notificationSubscribers and has no subscription',
    async (scenario) => {
      const { stage } = SYNTH_SCENARIOS[scenario];
      const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
      for (const template of Object.values(assembly.templates)) {
        expect(resourceIds(template, 'AWS::SNS::Subscription')).toEqual([]);
      }
    },
  );

  it('creates one Notification_Topic subscription for one entry in a JSON string', async () => {
    const assembly = await synthWithSubscribers(JSON.stringify([EMAIL]));
    const shared = assembly.templates[SHARED_STACK];
    if (!shared) throw new Error(`No ${SHARED_STACK} template`);

    const topicIds = resourceIds(shared, 'AWS::SNS::Topic');
    expect(topicIds).toHaveLength(1);
    const subscriptions = resourceIds(shared, 'AWS::SNS::Subscription').map(
      (id) => shared.Resources?.[id]?.Properties,
    );
    expect(subscriptions).toEqual([
      { Protocol: 'email', Endpoint: EMAIL.endpoint, TopicArn: { Ref: topicIds[0] } },
    ]);
    for (const [name, template] of Object.entries(assembly.templates)) {
      if (name !== SHARED_STACK) {
        expect(resourceIds(template, 'AWS::SNS::Subscription'), name).toEqual([]);
      }
    }
  }, 120000);

  it('fails synthesis naming an invalid entry', async () => {
    const value = JSON.stringify([EMAIL, { protocol: 'sms', endpoint: 'team@example.com' }]);
    await expect(synthWithSubscribers(value)).rejects.toThrow(
      'notificationSubscribers[1] (sms): protocol is not supported',
    );
  }, 120000);
});
