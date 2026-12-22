import { describe, expect, inject, it } from 'vitest';
import fc from 'fast-check';
import { loadAssembly, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/**
 * Property 11: Cross-stack references resolve.
 * **Validates: Requirements 17.5**
 */

const SHARED_SUFFIX = '-SharedInfra';

/** Collects every `Fn::ImportValue` operand found anywhere in a JSON value. */
function collectImports(node: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const item of node) collectImports(item, found);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'Fn::ImportValue') {
        found.push(value);
      } else {
        collectImports(value, found);
      }
    }
  }
  return found;
}

/** Renders a name that is a string or an `Fn::Join` of strings; other intrinsics are kept as JSON. */
function renderName(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object' && 'Fn::Join' in value) {
    const join = (value as { 'Fn::Join': [string, unknown[]] })['Fn::Join'];
    return join[1].map(renderName).join(join[0]);
  }
  return JSON.stringify(value);
}

const scenarios = Object.keys(SYNTH_SCENARIOS) as SynthScenario[];

describe('cross-stack references', () => {
  for (const scenario of scenarios) {
    describe(`${scenario} scenario`, () => {
      it('exports the invocation store table name and ARN from the shared stack', async () => {
        const assembly = await loadAssembly(
          SYNTH_SCENARIOS[scenario].stage,
          inject('synthOutdirs')[scenario],
        );
        const sharedName = Object.keys(assembly.templates).find((n) => n.endsWith(SHARED_SUFFIX));
        const outputs = assembly.templates[sharedName as string]?.Outputs ?? {};
        for (const key of ['InvocationStoreTableName', 'InvocationStoreTableArn']) {
          expect(outputs[key], key).toBeDefined();
          expect(renderName(outputs[key]?.Export?.Name)).toContain(key.replace(/^I/, 'i'));
        }
      });

      it('resolves every Fn::ImportValue in agent templates to a shared export', async () => {
        const assembly = await loadAssembly(
          SYNTH_SCENARIOS[scenario].stage,
          inject('synthOutdirs')[scenario],
        );
        const sharedName = Object.keys(assembly.templates).find((n) => n.endsWith(SHARED_SUFFIX));
        expect(sharedName).toBeDefined();
        const shared = assembly.templates[sharedName as string];
        const exportNames = new Set(
          Object.values(shared?.Outputs ?? {})
            .filter((o) => o.Export?.Name !== undefined)
            .map((o) => renderName(o.Export?.Name)),
        );

        const agentTemplates = Object.entries(assembly.templates).filter(
          ([name]) => name !== sharedName,
        );
        expect(agentTemplates.length).toBeGreaterThan(0);

        const imports = agentTemplates.flatMap(([stack, template]) =>
          collectImports(template).map((operand) => ({ stack, name: renderName(operand) })),
        );

        const unresolved = imports.filter(({ name }) => !exportNames.has(name));
        expect(unresolved).toEqual([]);

        // Property form: any import drawn from the synthesized set resolves.
        if (imports.length > 0) {
          fc.assert(
            fc.property(fc.constantFrom(...imports), ({ name }) => exportNames.has(name)),
            { numRuns: 100 },
          );
        }
      });
    });
  }
});
