import * as cdk from 'aws-cdk-lib';
import * as fc from 'fast-check';
import { describe, it } from 'vitest';

// Equivalent copy of `cfnOutputKey` in test/support/output-key.ts (repo root). The cdk package
// must not import across packages by relative path, so the stripping logic is repeated here.
function cfnOutputKey(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, '');
}

// Feature: phase-3-drift-and-closeout, Property 7
// Property 7: The output key helper equals the key CDK writes.
// **Validates: Requirements 8.1, 8.4**
describe('Property 7: cfnOutputKey equals the key CDK writes', () => {
  // Labels like those used in construct ids: letters, digits and the separators seen in
  // real config labels. Each label must keep at least one alphanumeric character so the
  // logical ID is not empty, and ids must stay unique after stripping.
  const labelArb = fc
    .array(
      fc.constantFrom(
        ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_. '.split(''),
      ),
      {
        minLength: 1,
        maxLength: 24,
      },
    )
    .map((chars) => chars.join(''))
    .filter((label) => /[A-Za-z0-9]/.test(label));

  it('maps the id of every CfnOutput to its logical ID in the synthesized template', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(labelArb, { minLength: 1, maxLength: 8, selector: cfnOutputKey }),
        (labels) => {
          const app = new cdk.App();
          const stack = new cdk.Stack(app, 'KeyStack');
          for (const label of labels) {
            new cdk.CfnOutput(stack, `ProfileEntityId-${label}`, { value: 'x' });
          }
          const template = app.synth().getStackByName('KeyStack').template as {
            Outputs?: Record<string, unknown>;
          };
          const written = Object.keys(template.Outputs ?? {}).sort();
          const expected = labels.map((label) => cfnOutputKey(`ProfileEntityId-${label}`)).sort();
          if (JSON.stringify(written) !== JSON.stringify(expected)) {
            throw new Error(
              `expected ${JSON.stringify(expected)}, CDK wrote ${JSON.stringify(written)}`,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
