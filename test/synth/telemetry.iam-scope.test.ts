import { NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import {
  actionsOf,
  METRIC_NAMESPACE,
  PUT_METRIC_DATA,
  roleStatements,
  type Statement,
  type TemplateResources,
} from '../support/iam-statements.js';
import { loadAssembly, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/**
 * Enrichment_Lambda role: no iam:* action, no lambda:InvokeFunction, no statement on the Breaker
 * Lambda, and PutMetricData only with the namespace condition.
 */
describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope of the Enrichment_Lambda role (%s scenario)',
  (scenario) => {
    it('holds no iam:*, no lambda:InvokeFunction, nothing on the Breaker Lambda', async () => {
      const { stage } = SYNTH_SCENARIOS[scenario];
      const naming = new NamingGenerator(stage);
      const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);

      let roleId: string | undefined;
      let breakerId: string | undefined;
      let resources: TemplateResources | undefined;
      for (const template of Object.values(assembly.templates)) {
        for (const [id, r] of Object.entries(template.Resources ?? {})) {
          if (r.Type !== 'AWS::Lambda::Function') continue;
          if (r.Properties?.FunctionName === naming.enrichmentLambdaName()) {
            roleId = (r.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
              'Fn::GetAtt'
            ]?.[0];
            resources = template.Resources;
          }
          if (r.Properties?.FunctionName === naming.lambdaName('breaker-trip')) breakerId = id;
        }
      }
      if (!roleId || !resources || !breakerId)
        throw new Error('Enrichment role or Breaker missing');

      const statements = roleStatements(resources, roleId);
      expect(statements.length).toBeGreaterThan(0);
      const actions = statements.flatMap((s) => actionsOf(s)).map((a) => a.toLowerCase());
      expect(actions.filter((a) => a === '*' || a.startsWith('iam:'))).toEqual([]);
      expect(actions.filter((a) => a === 'lambda:invokefunction' || a === 'lambda:*')).toEqual([]);
      const onBreaker = statements.filter((s) => JSON.stringify(s.Resource).includes(breakerId));
      expect(onBreaker).toEqual([]);

      const putMetric = statements.filter((s) =>
        actionsOf(s).some((a) => a.toLowerCase() === PUT_METRIC_DATA),
      );
      expect(putMetric.length).toBeGreaterThan(0);
      for (const s of putMetric) {
        expect(s.Condition?.StringEquals?.['cloudwatch:namespace']).toBe(METRIC_NAMESPACE);
      }
    });
  },
);

/**
 * Invocation_Store grants. Enrichment role: BatchWriteItem on the table ARN only. Query role:
 * Query on the table and its request-lookup index, GetItem on the table. No other role holds an
 * action on the table.
 */
describe('IAM scope of the Invocation_Store (default scenario)', () => {
  it('grants exactly the two Lambda roles their actions and no other role any', async () => {
    const { stage } = SYNTH_SCENARIOS.default;
    const naming = new NamingGenerator(stage);
    const assembly = await loadAssembly(stage, inject('synthOutdirs').default);
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
    if (!resources) throw new Error('No SharedInfra template');

    const tableId = Object.entries(resources).find(
      ([, r]) =>
        r.Type === 'AWS::DynamoDB::Table' &&
        r.Properties?.TableName === naming.invocationStoreTableName(),
    )?.[0];
    if (!tableId) throw new Error('No invocation store table');

    const roleIdOf = (name: string): string => {
      const fn = Object.values(resources).find(
        (r) => r.Type === 'AWS::Lambda::Function' && r.Properties?.FunctionName === name,
      );
      const id = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!id) throw new Error('No role for ' + name);
      return id;
    };
    const writerRole = roleIdOf(naming.enrichmentLambdaName());
    const readerRole = roleIdOf(naming.lambdaName('query-invocations'));
    expect(writerRole).not.toBe(readerRole);

    const onTable = (s: Statement): boolean => JSON.stringify(s.Resource).includes(tableId);
    const isIndexOnly = (s: Statement): boolean =>
      JSON.stringify(s.Resource).includes('/index/gsi1');

    // Writer: one statement, BatchWriteItem, table ARN only (no index entry).
    const writer = roleStatements(resources, writerRole).filter(onTable);
    expect(writer).toHaveLength(1);
    expect(actionsOf(writer[0] as Statement)).toEqual(['dynamodb:BatchWriteItem']);
    expect(isIndexOnly(writer[0] as Statement)).toBe(false);

    // Reader: Query on table and index, GetItem on the table only.
    const reader = roleStatements(resources, readerRole).filter(onTable);
    const query = reader.filter((s) => actionsOf(s).includes('dynamodb:Query'));
    const get = reader.filter((s) => actionsOf(s).includes('dynamodb:GetItem'));
    expect(reader).toHaveLength(2);
    expect(query).toHaveLength(1);
    expect(get).toHaveLength(1);
    expect(actionsOf(query[0] as Statement)).toEqual(['dynamodb:Query']);
    expect(isIndexOnly(query[0] as Statement)).toBe(true);
    expect(actionsOf(get[0] as Statement)).toEqual(['dynamodb:GetItem']);
    expect(isIndexOnly(get[0] as Statement)).toBe(false);

    // No other role, in any stack, holds an action on the table.
    const holders: string[] = [];
    for (const [stackName, template] of Object.entries(assembly.templates)) {
      const rs = template.Resources ?? {};
      for (const [roleId, role] of Object.entries(rs)) {
        if (role.Type !== 'AWS::IAM::Role') continue;
        if (
          stackName === naming.stackName('SharedInfra') &&
          [writerRole, readerRole].includes(roleId)
        )
          continue;
        for (const s of roleStatements(rs, roleId)) {
          const text = JSON.stringify(s.Resource);
          if (text.includes(tableId) || text.includes('invocationStoreTable')) {
            holders.push(`${stackName}/${roleId}`);
          }
        }
      }
    }
    expect(holders).toEqual([]);
  });
});
