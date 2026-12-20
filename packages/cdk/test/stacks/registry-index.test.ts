import { describe, it, expect } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { NamingGenerator, REGISTRY_INDEXES } from '@hecaton/core';
import { SharedInfraStack } from '../../lib/stacks/shared-infra.stack.js';

/**
 * Requirement 11.11: the Agent_Registry table defines every Registry_Index that the registry
 * adapter queries.
 *
 * `@hecaton/cdk` cannot import `@hecaton/api`, so this test cannot read the adapter. The link is
 * `REGISTRY_INDEXES` in `@hecaton/core`: the api test `agent-registry.adapter.test.ts` asserts that
 * every `IndexName` the adapter sends is a `REGISTRY_INDEXES` value, and this test asserts that
 * the registry table defines every `REGISTRY_INDEXES` value.
 */

const app = new App();
const stack = new SharedInfraStack(app, 'TestStack', { stage: 'test' });
const template = Template.fromStack(stack);
const naming = new NamingGenerator('test');

interface GlobalSecondaryIndexJson {
  IndexName?: string;
}

describe('Agent_Registry table Registry_Index names', () => {
  it('defines a global secondary index for every REGISTRY_INDEXES value', () => {
    const tables = Object.values(
      template.findResources('AWS::DynamoDB::Table', {
        Properties: { TableName: naming.agentRegistryTableName() },
      }),
    );
    expect(tables).toHaveLength(1);

    const indexes: GlobalSecondaryIndexJson[] = tables[0].Properties.GlobalSecondaryIndexes ?? [];
    const definedIndexNames = indexes.map((index) => index.IndexName);

    for (const indexName of Object.values(REGISTRY_INDEXES)) {
      expect(definedIndexNames, `Registry_Index ${indexName}`).toContain(indexName);
    }
  });
});
