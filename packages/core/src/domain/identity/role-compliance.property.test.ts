import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NamingGenerator } from '../../constants/naming.js';
import type { AgentType } from '../../types/index.js';
import { evaluateRoleCompliance } from './role-compliance.js';
import type { RoleComplianceFinding } from './role-compliance.js';

const stageArb = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);
const configNameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,19}$/);
const agentTypeArb = fc.constantFrom<AgentType>(
  'agentcore-managed',
  'openclaw',
  'agentcore-runtime',
);
const boundaryArb = fc
  .stringMatching(/^[a-z0-9-]{1,20}$/)
  .map((n) => `arn:aws:iam::123456789012:policy/${n}`);

type TagFault = 'none' | 'missing' | 'wrong';
const tagFaultArb = fc.constantFrom<TagFault>('none', 'missing', 'wrong');

const anyTagsArb = fc.dictionary(fc.string({ maxLength: 30 }), fc.string({ maxLength: 30 }));

describe('evaluateRoleCompliance properties', () => {
  // Feature: phase-3-drift-and-closeout, Property 1: Roles outside the agent-role shape are not applicable
  // **Validates: Requirements 1.1**
  it('Property 1: a role name outside the stage agent-role shape is NOT_APPLICABLE with no findings', () => {
    fc.assert(
      fc.property(
        stageArb,
        fc.oneof(
          fc.string({ maxLength: 60 }),
          fc.constant(''),
          // another stage's agent role
          configNameArb.chain((c) => stageArb.map((s) => `hecaton-${s}-${c}-agent-role`)),
          // wrong or extra suffix
          configNameArb.map((c) => `hecaton-STAGE-${c}-agent-role-extra`),
          configNameArb.map((c) => `hecaton-STAGE-${c}-agent`),
          // missing config name
          fc.constant('hecaton-STAGE--agent-role'),
          fc.constant('hecaton-STAGE-agent-role'),
          // missing prefix
          configNameArb.map((c) => `STAGE-${c}-agent-role`),
          // other hecaton resource names
          configNameArb.map((c) => `hecaton-${c}-profile`),
          fc.constant('hecaton-evaluate-role-drift'),
          configNameArb.map((c) => `hecaton-STAGE-${c}-evaluate-role-drift`),
        ),
        anyTagsArb,
        fc.option(boundaryArb, { nil: undefined }),
        (stage, rawName, tags, boundary) => {
          const roleName = rawName.replace('STAGE', stage);
          const shape = new RegExp(`^hecaton-${stage}-.+-agent-role$`);
          fc.pre(!shape.test(roleName));

          const verdict = evaluateRoleCompliance({
            stage,
            roleName,
            tags,
            permissionsBoundaryArn: boundary,
          });

          expect(verdict.result).toBe('NOT_APPLICABLE');
          expect(verdict.findings).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: phase-3-drift-and-closeout, Property 2: The findings equal the injected faults
  // **Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6**
  it('Property 2: the findings equal the injected faults', () => {
    fc.assert(
      fc.property(
        stageArb,
        configNameArb,
        agentTypeArb,
        boundaryArb,
        fc.array(tagFaultArb, { minLength: 4, maxLength: 4 }),
        fc.boolean(),
        (stage, configName, agentType, boundary, tagFaults, dropBoundary) => {
          const naming = new NamingGenerator(stage);
          const compliantTags = naming.agentTags(configName, { agentType });
          const tagKeys = Object.keys(compliantTags);
          expect(tagKeys).toHaveLength(4);

          const tags: Record<string, string> = { ...compliantTags };
          const expectedFindings: RoleComplianceFinding[] = [];
          tagKeys.forEach((tagKey, i) => {
            const fault = tagFaults[i];
            if (fault === 'missing') {
              delete tags[tagKey];
              expectedFindings.push({ code: 'missing-tag', tagKey });
            } else if (fault === 'wrong') {
              tags[tagKey] = `${compliantTags[tagKey]}-wrong`;
              expectedFindings.push({ code: 'wrong-tag-value', tagKey });
            }
          });
          if (dropBoundary) expectedFindings.push({ code: 'missing-boundary' });

          const verdict = evaluateRoleCompliance({
            stage,
            roleName: naming.roleName(configName),
            tags,
            permissionsBoundaryArn: dropBoundary ? undefined : boundary,
          });

          expect(verdict.configName).toBe(configName);
          expect(verdict.findings).toEqual(expectedFindings);
          expect(verdict.result).toBe(
            expectedFindings.length === 0 ? 'COMPLIANT' : 'NON_COMPLIANT',
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
