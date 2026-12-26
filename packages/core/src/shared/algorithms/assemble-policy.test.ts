import { describe, it, expect } from 'vitest';

import { assemblePolicy } from './assemble-policy.js';
import type { PolicyAssemblyContext } from './assemble-policy.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { generateId } from '../../utilities/index.js';
import type { GrantRecord, IamStatement, ShapeTemplate } from '../../types/index.js';

const PROFILE_ARN = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
const context: PolicyAssemblyContext = { profileArns: [PROFILE_ARN] };

const INVOKE_ACTIONS = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];

/** The two statements one core-invocation row resolves to under `context`. */
const CORE_INVOCATION_STATEMENTS: IamStatement[] = [
  { Effect: 'Allow', Action: INVOKE_ACTIONS, Resource: PROFILE_ARN },
  {
    Effect: 'Allow',
    Action: INVOKE_ACTIONS,
    Resource: 'arn:aws:bedrock:*::foundation-model/*',
    Condition: { StringEquals: { 'bedrock:InferenceProfileArn': PROFILE_ARN } },
  },
];

/** A statement as a shape template declares it: condition values are scalar. */
type TemplateStatement = ShapeTemplate['statements'][number];

const BUCKET_ARN = 'arn:aws:s3:::my-bucket';
const DATA_PARAMS = { bucketArn: BUCKET_ARN, prefix: 'data/' };

/** The two statements one s3-prefix-read row with `prefix` resolves to. */
const s3ReadStatements = (prefix: string): IamStatement[] => [
  { Effect: 'Allow', Action: 's3:GetObject', Resource: `${BUCKET_ARN}/${prefix}*` },
  {
    Effect: 'Allow',
    Action: 's3:ListBucket',
    Resource: BUCKET_ARN,
    Condition: { StringLike: { 's3:prefix': `${prefix}*` } },
  },
];

/** A ledger row. Each row gets an independent random UUIDv7 grantId, as legacy rows have. */
const row = (overrides: Partial<GrantRecord> = {}): GrantRecord => ({
  grantId: generateId(),
  configName: 'my-agent',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2024-01-01T00:00:00.000Z',
  grantedBy: 'admin',
  ...overrides,
});

/** A shape without parameters whose statements resolve unchanged. */
const shape = (shapeName: string, statements: TemplateStatement[]): ShapeTemplate => ({
  shapeName,
  riskTier: 'low',
  requiredParameters: [],
  statements,
});

describe('assemblePolicy deduplication', () => {
  it('assembles legacy core-invocation rows with random grant IDs into the policy of one row', () => {
    const legacyRows = [
      row({ grantedAt: '2024-03-01T00:00:00.000Z' }),
      row({ grantedAt: '2024-01-01T00:00:00.000Z', grantedBy: 'other-admin' }),
      row({ grantedAt: '2024-02-01T00:00:00.000Z', expiresAt: '2024-06-01T00:00:00.000Z' }),
    ];

    const policy = assemblePolicy(legacyRows, SHAPE_CATALOG, context);

    expect(policy).toEqual(assemblePolicy([legacyRows[1]], SHAPE_CATALOG, context));
    expect(policy.Statement).toEqual(CORE_INVOCATION_STATEMENTS);
  });

  it('keeps the statements of every row of one shape with different parameters', () => {
    const data = row({ shapeName: 's3-prefix-read', parameters: DATA_PARAMS });
    const logs = row({
      shapeName: 's3-prefix-read',
      parameters: { ...DATA_PARAMS, prefix: 'logs/' },
    });

    const policy = assemblePolicy([data, logs], SHAPE_CATALOG, context);

    expect(policy.Statement).toEqual([...s3ReadStatements('data/'), ...s3ReadStatements('logs/')]);
  });

  it('keeps one copy of a statement that rows of different identities both resolve to', () => {
    // Its first statement equals the ListBucket statement of s3-prefix-read.
    const bucketList: ShapeTemplate = {
      shapeName: 'bucket-list',
      riskTier: 'low',
      requiredParameters: ['bucketArn', 'prefix'],
      statements: [
        {
          Effect: 'Allow',
          Action: 's3:ListBucket',
          Resource: '${bucketArn}',
          Condition: { StringLike: { 's3:prefix': '${prefix}*' } },
        },
        { Effect: 'Allow', Action: 's3:GetBucketLocation', Resource: '${bucketArn}' },
      ],
    };
    const rows = [
      row({ shapeName: 's3-prefix-read', parameters: DATA_PARAMS }),
      // A parameter the shape does not read: a different Grant_Identity with equal statements.
      row({ shapeName: 's3-prefix-read', parameters: { note: 'audit', ...DATA_PARAMS } }),
      row({ shapeName: 'bucket-list', parameters: DATA_PARAMS }),
    ];

    const policy = assemblePolicy(rows, [...SHAPE_CATALOG, bucketList], context);

    expect(policy.Statement).toEqual([
      ...s3ReadStatements('data/'),
      { Effect: 'Allow', Action: 's3:GetBucketLocation', Resource: BUCKET_ARN },
    ]);
  });

  it('treats Action and Resource as sets and ignores Condition key order', () => {
    const first: TemplateStatement = {
      Effect: 'Allow',
      Action: ['s3:PutObject', 's3:GetObject'],
      Resource: ['arn:aws:s3:::bucket-b/*', 'arn:aws:s3:::bucket-a/*'],
      Condition: {
        StringEquals: {
          'aws:RequestedRegion': 'us-east-1',
          'aws:PrincipalAccount': '123456789012',
        },
        Bool: { 'aws:SecureTransport': 'true' },
      },
    };
    const reordered: TemplateStatement = {
      Effect: 'Allow',
      Action: ['s3:GetObject', 's3:PutObject', 's3:GetObject'],
      Resource: ['arn:aws:s3:::bucket-a/*', 'arn:aws:s3:::bucket-b/*'],
      Condition: {
        Bool: { 'aws:SecureTransport': 'true' },
        StringEquals: {
          'aws:PrincipalAccount': '123456789012',
          'aws:RequestedRegion': 'us-east-1',
        },
      },
    };
    const single: TemplateStatement = {
      Effect: 'Allow',
      Action: 's3:GetObject',
      Resource: 'arn:aws:s3:::bucket-a/*',
    };
    const singleAsArrays: TemplateStatement = {
      Effect: 'Allow',
      Action: ['s3:GetObject'],
      Resource: ['arn:aws:s3:::bucket-a/*'],
    };
    const catalog = [shape('first', [first, single]), shape('second', [reordered, singleAsArrays])];

    const policy = assemblePolicy(
      [row({ shapeName: 'first' }), row({ shapeName: 'second' })],
      catalog,
      context,
    );

    // The first statement of each normalized form is kept as written.
    expect(policy.Statement).toEqual([first, single]);
  });

  it('keeps statements that differ in Effect, Action, Resource, or Condition', () => {
    const allow: TemplateStatement = {
      Effect: 'Allow',
      Action: 's3:GetObject',
      Resource: 'arn:aws:s3:::bucket-a/*',
    };
    const variants: TemplateStatement[] = [
      allow,
      { ...allow, Effect: 'Deny' },
      { ...allow, Action: ['s3:GetObject', 's3:PutObject'] },
      { ...allow, Resource: 'arn:aws:s3:::bucket-b/*' },
      { ...allow, Condition: {} },
      { ...allow, Condition: { Bool: { 'aws:SecureTransport': 'true' } } },
      { ...allow, Condition: { Bool: { 'aws:SecureTransport': 'false' } } },
      { ...allow, Condition: { Bool: { 'aws:ViaAWSService': 'true' } } },
      { ...allow, Condition: { StringEquals: { 'aws:SecureTransport': 'true' } } },
    ];

    const policy = assemblePolicy(
      [row({ shapeName: 'variants' })],
      [shape('variants', variants)],
      context,
    );

    expect(policy.Statement).toEqual(variants);
  });

  it('returns the same policy for a list followed by itself', () => {
    const logGroupArn = 'arn:aws:logs:us-east-1:123456789012:log-group:/my-agent';
    const rows = [
      row({ grantedAt: '2024-02-01T00:00:00.000Z' }),
      row({ shapeName: 's3-prefix-read', parameters: DATA_PARAMS }),
      row({ grantedAt: '2024-01-01T00:00:00.000Z' }),
      row({ shapeName: 'cloudwatch-logs-read', parameters: { logGroupArn } }),
    ];

    const policy = assemblePolicy(rows, SHAPE_CATALOG, context);

    expect(assemblePolicy([...rows, ...rows], SHAPE_CATALOG, context)).toEqual(policy);
    expect(policy.Statement).toEqual([
      ...CORE_INVOCATION_STATEMENTS,
      ...s3ReadStatements('data/'),
      {
        Effect: 'Allow',
        Action: ['logs:GetLogEvents', 'logs:FilterLogEvents', 'logs:DescribeLogStreams'],
        Resource: logGroupArn,
      },
    ]);
  });
});

describe('assemblePolicy core-invocation with several profiles', () => {
  const FOUNDATION_MODELS = 'arn:aws:bedrock:*::foundation-model/*';
  const PROFILE_B = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/def456';

  it('emits scalar condition and resource values for one profile, as before', () => {
    const policy = assemblePolicy([row()], SHAPE_CATALOG, { profileArns: [PROFILE_ARN] });

    expect(policy.Statement).toEqual(CORE_INVOCATION_STATEMENTS);
    expect(policy.Statement[1].Condition).toEqual({
      StringEquals: { 'bedrock:InferenceProfileArn': PROFILE_ARN },
    });
  });

  it('emits arrays in context order for two profiles', () => {
    const policy = assemblePolicy([row()], SHAPE_CATALOG, {
      profileArns: [PROFILE_B, PROFILE_ARN],
    });

    expect(policy.Statement).toEqual([
      { Effect: 'Allow', Action: INVOKE_ACTIONS, Resource: [PROFILE_B, PROFILE_ARN] },
      {
        Effect: 'Allow',
        Action: INVOKE_ACTIONS,
        Resource: FOUNDATION_MODELS,
        Condition: { StringEquals: { 'bedrock:InferenceProfileArn': [PROFILE_B, PROFILE_ARN] } },
      },
    ]);
  });

  it('emits the single deny-all statement for zero profiles', () => {
    const policy = assemblePolicy([row()], SHAPE_CATALOG, { profileArns: [] });

    expect(policy.Statement).toEqual([{ Effect: 'Deny', Action: '*', Resource: '*' }]);
  });
});

describe('assemblePolicy condition value deduplication', () => {
  /**
   * Shape templates are scalar-only, and `resolveShape` passes each condition value through
   * `String.prototype.replace`. A stand-in whose `replace` returns the wanted value puts a list
   * into an assembled statement, so it reaches the deduplication pass through `assemblePolicy`.
   * The property test in `assemble-policy.condition-sets.property.test.ts` uses the same technique.
   */
  const carrying = (value: string | string[]): string =>
    ({ replace: () => value }) as unknown as string;

  const withConditionValue = (shapeName: string, value: string | string[]): ShapeTemplate =>
    shape(shapeName, [
      {
        Effect: 'Allow',
        Action: 'bedrock:InvokeModel',
        Resource: '*',
        Condition: { StringEquals: { 'bedrock:InferenceProfileArn': carrying(value) } },
      },
    ]);

  const countStatements = (a: string | string[], b: string | string[]): number =>
    assemblePolicy(
      [row({ shapeName: 'first' }), row({ shapeName: 'second' })],
      [withConditionValue('first', a), withConditionValue('second', b)],
      context,
    ).Statement.length;

  it('treats ["b","a"] and ["a","b"] as equal', () => {
    expect(countStatements(['b', 'a'], ['a', 'b'])).toBe(1);
  });

  it('treats "a" and ["a"] as equal', () => {
    expect(countStatements('a', ['a'])).toBe(1);
  });

  it('keeps ["a","b"] and ["a","c"] apart', () => {
    expect(countStatements(['a', 'b'], ['a', 'c'])).toBe(2);
  });
});
