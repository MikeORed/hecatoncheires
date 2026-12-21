import { describe, it, expect } from 'vitest';
import { ShapeTemplateSchema } from './shape-template.schema.js';

const template = (value: unknown) => ({
  shapeName: 'example',
  riskTier: 'low',
  requiredParameters: [],
  statements: [
    {
      Effect: 'Allow',
      Action: 's3:GetObject',
      Resource: '*',
      Condition: { StringEquals: { 'aws:PrincipalAccount': value } },
    },
  ],
});

describe('ShapeTemplateSchema condition values', () => {
  it('accepts a scalar condition value', () => {
    expect(ShapeTemplateSchema.safeParse(template('123456789012')).success).toBe(true);
  });

  it('rejects an array condition value', () => {
    expect(ShapeTemplateSchema.safeParse(template(['123456789012'])).success).toBe(false);
  });
});
