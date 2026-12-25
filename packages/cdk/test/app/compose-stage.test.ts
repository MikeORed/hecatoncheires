import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import { describe, expect, it } from 'vitest';
import { composeStage } from '../../lib/app/compose-stage.js';
import type { Seed } from '../../lib/app/load-seeds.js';

const managedSeed: Seed = {
  configName: 'test-managed',
  agentType: 'agentcore-managed',
  modelBindings: [{ modelId: 'us.anthropic.claude-sonnet-4-6', label: 'default' }],
  thresholds: {
    outputTokensPerHour: 500,
    guardrailBlocksPer10Min: 3,
    guardrailObservationsPerHour: 20,
  },
  harnessConfig: {
    systemPrompt: 'You are a test agent.',
    maxIterations: 10,
    maxTokens: 4096,
    timeoutSeconds: 120,
  },
};
const runtimeSeed: Seed = {
  configName: 'test-runtime',
  agentType: 'agentcore-runtime',
  modelBindings: [{ modelId: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', label: 'default' }],
  thresholds: {
    outputTokensPerHour: 500,
    guardrailBlocksPer10Min: 3,
    guardrailObservationsPerHour: 20,
  },
  runtimeConfig: {
    entry: '/fake/agents/runtime-strands/src/main.ts',
    systemPrompt: 'You are a test agent.',
    maxOutputTokens: 64,
    idleSessionTimeoutSeconds: 120,
    maxSessionLifetimeSeconds: 900,
  },
};
const openclawSeed: Seed = { configName: 'other', agentType: 'openclaw' };
const missingSiteBuild = join('nowhere', 'dist', 'app');

function newApp(context: Record<string, unknown>): App {
  return new App({ context: { adminEmail: 'admin@example.com', ...context } });
}

describe('composeStage', () => {
  it('builds SharedInfra and one stack per managed seed only', () => {
    const app = newApp({ stage: 'test' });
    const composed = composeStage(app, {
      seeds: [managedSeed, openclawSeed],
      siteBuildDir: missingSiteBuild,
    });
    const ids = app.node.children.map((c) => c.node.id).sort();
    expect(ids).toEqual(['Hecaton-Test-AgentConfig-TestManaged', 'Hecaton-Test-SharedInfra']);
    expect(composed.stage).toBe('test');
    expect(composed.agentStacks).toHaveLength(1);
  });

  it('builds no Web stack without the flag', () => {
    const app = newApp({ stage: 'test' });
    const composed = composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild });
    expect(composed.web).toBeUndefined();
  });

  it('throws the site build message when deployWeb is on and the build is missing', () => {
    const app = newApp({ stage: 'test', deployWeb: 'true' });
    expect(() =>
      composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild }),
    ).toThrow(/No SPA build at/);
  });

  it('refuses logging ownership on an itest stage', () => {
    const app = newApp({ stage: 'itest' });
    expect(() =>
      composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild }),
    ).toThrow(/Stage itest must not own the account Bedrock logging configuration/);
  });

  it('builds an itest stage with the logging switch off and a Log_Tap', () => {
    const app = newApp({
      stage: 'itest',
      manageBedrockLogging: 'false',
      bedrockLogTapGroup: '/aws/bedrock/invocations/dev',
    });
    const composed = composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild });
    expect(composed.stage).toBe('itest');
  });

  it('refuses a Log_Tap on a stage that owns logging', () => {
    const app = newApp({ stage: 'test', bedrockLogTapGroup: '/aws/bedrock/invocations/dev' });
    expect(() =>
      composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild }),
    ).toThrow(/bedrockLogTapGroup needs -c manageBedrockLogging=false/);
  });

  it('refuses the Web stack on prod', () => {
    const app = newApp({ stage: 'prod', deployWeb: 'true' });
    expect(() =>
      composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild }),
    ).toThrow(/not available on stage prod/);
  });

  describe('Runtime seeds and the Spend_Budget key', () => {
    it('builds a stack per managed and runtime seed, each depending on SharedInfra, and none for openclaw', () => {
      const app = newApp({ stage: 'test' });
      const composed = composeStage(app, {
        seeds: [managedSeed, runtimeSeed, openclawSeed],
        siteBuildDir: missingSiteBuild,
      });
      const ids = app.node.children.map((c) => c.node.id).sort();
      expect(ids).toEqual([
        'Hecaton-Test-AgentConfig-TestManaged',
        'Hecaton-Test-AgentConfig-TestRuntime',
        'Hecaton-Test-SharedInfra',
      ]);
      expect(composed.agentStacks).toHaveLength(1);
      expect(composed.runtimeStacks).toHaveLength(1);
      expect(composed.runtimeStacks[0]!.stackName).toBe('Hecaton-Test-AgentConfig-TestRuntime');
      for (const stack of [...composed.agentStacks, ...composed.runtimeStacks]) {
        expect(stack.dependencies).toContain(composed.sharedInfra);
      }
    });

    it('builds no runtime stack when there is no runtime seed', () => {
      const app = newApp({ stage: 'test' });
      const composed = composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild });
      expect(composed.runtimeStacks).toEqual([]);
    });

    it('fails synthesis when the observation alarm of a runtime seed has no projection', () => {
      const here = dirname(fileURLToPath(import.meta.url));
      const config = JSON.parse(
        readFileSync(
          join(here, '..', '..', 'lib', 'config', 'telemetry-config.default.json'),
          'utf8',
        ),
      ) as { metricProjections: Array<{ metricName: string; enabled: boolean }> };
      for (const projection of config.metricProjections) {
        if (projection.metricName === 'GuardrailObservedCount') projection.enabled = false;
      }
      const app = newApp({ stage: 'test', telemetryConfig: config });
      expect(() =>
        composeStage(app, { seeds: [runtimeSeed], siteBuildDir: missingSiteBuild }),
      ).toThrow(/hecaton-test-test-runtime-default-observation-alarm/);
    });

    it('fails synthesis naming the key when spendBudgetUsd is invalid', () => {
      for (const bad of ['abc', '0', -5, '1001']) {
        const app = newApp({ stage: 'test', spendBudgetUsd: bad });
        expect(() =>
          composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild }),
        ).toThrow(/spendBudgetUsd/);
      }
    });

    it('accepts a valid spendBudgetUsd as a string or a number', () => {
      for (const ok of ['3', 3]) {
        const app = newApp({ stage: 'test', spendBudgetUsd: ok });
        expect(() =>
          composeStage(app, { seeds: [managedSeed], siteBuildDir: missingSiteBuild }),
        ).not.toThrow();
      }
    });
  });
});
