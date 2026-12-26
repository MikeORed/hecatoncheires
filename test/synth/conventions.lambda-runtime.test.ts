import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { loadAssembly, REPO_ROOT, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/** The adopted runtime follows the Node major pinned in .nvmrc (for example `nodejs26.x`). */
const nodeMajor = readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf-8').trim().replace(/^v/, '');
const ADOPTED_RUNTIME = `nodejs${nodeMajor.split('.')[0]}.x`;

/**
 * CDK-internal providers (for example the custom resource provider framework or
 * log-retention helpers) are created by aws-cdk-lib with a CDK-managed runtime that
 * Hecatoncheires does not control. They are recognized by the absence of a
 * `hecaton-` function name and by CDK's `Custom::` / `AWS679f53fac002430cb0da5b7982bd2287`
 * style logical ids. Only functions created by Hecatoncheires code are held to the
 * adopted runtime; the deprecated runtime is forbidden everywhere.
 */
function isCdkInternal(logicalId: string, props: Record<string, unknown> | undefined): boolean {
  const name = props?.FunctionName;
  if (typeof name === 'string' && name.startsWith('hecaton-')) return false;
  return (
    /^AWS[0-9a-f]{20,}/i.test(logicalId) ||
    /^Custom/.test(logicalId) ||
    /LogRetention/i.test(logicalId) ||
    /Provider/i.test(logicalId)
  );
}

describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'Lambda runtime (%s)',
  (scenario) => {
    it('uses the adopted runtime on every Hecatoncheires function and never nodejs20.x', async () => {
      const outdir = inject('synthOutdirs')[scenario];
      const assembly = await loadAssembly(SYNTH_SCENARIOS[scenario].stage, outdir);

      let owned = 0;
      for (const [stackName, template] of Object.entries(assembly.templates)) {
        for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
          if (resource.Type !== 'AWS::Lambda::Function') continue;
          const runtime = resource.Properties?.Runtime;
          expect(runtime, `${stackName}/${logicalId}`).not.toBe('nodejs20.x');
          if (isCdkInternal(logicalId, resource.Properties)) continue;
          owned += 1;
          expect(runtime, `${stackName}/${logicalId}`).toBe(ADOPTED_RUNTIME);
        }
      }
      expect(owned).toBeGreaterThan(0);
    });
  },
);
