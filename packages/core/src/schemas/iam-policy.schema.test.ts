import { describe, it, expect } from 'vitest';
import { IamStatementSchema } from './iam-policy.schema.js';

const statement = (value: unknown) => ({
  Effect: 'Allow',
  Action: 'bedrock:InvokeModel',
  Resource: '*',
  Condition: { StringEquals: { 'bedrock:InferenceProfileArn': value } },
});

describe('IamStatementSchema condition values', () => {
  it('rejects an empty array condition value', () => {
    expect(IamStatementSchema.safeParse(statement([])).success).toBe(false);
  });

  it('accepts a one-element array condition value', () => {
    expect(IamStatementSchema.safeParse(statement(['a'])).success).toBe(true);
  });

  it('accepts a scalar condition value', () => {
    expect(IamStatementSchema.safeParse(statement('a')).success).toBe(true);
  });
});
