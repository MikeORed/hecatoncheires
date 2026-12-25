import { describe, expect, it } from 'vitest';

import { extractProfileEntityId } from './profile-entity-id.js';

/** The `modelId` of every record in the spike fixtures (`test/fixtures/invocation-logs/*.json`). */
const SPIKE_MODEL_ID =
  'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/a1b2c3d4e5f6';

interface ArnParts {
  partition?: string;
  service?: string;
  region?: string;
  account?: string;
  resourceType?: string;
  id?: string;
}

/** An ARN with the fields of `SPIKE_MODEL_ID` except the given ones. */
function profileArn({
  partition = 'aws',
  service = 'bedrock',
  region = 'us-east-1',
  account = '111111111111',
  resourceType = 'application-inference-profile',
  id = 'a1b2c3d4e5f6',
}: ArnParts = {}): string {
  return `arn:${partition}:${service}:${region}:${account}:${resourceType}/${id}`;
}

describe('extractProfileEntityId', () => {
  it('returns the last path segment of the spike fixture modelId', () => {
    expect(profileArn()).toBe(SPIKE_MODEL_ID);
    expect(extractProfileEntityId(SPIKE_MODEL_ID)).toEqual({
      status: 'ok',
      profileEntityId: 'a1b2c3d4e5f6',
    });
  });

  it.each([
    { partition: 'aws', region: 'us-west-2' },
    { partition: 'aws-cn', region: 'cn-north-1' },
    { partition: 'aws-us-gov', region: 'us-gov-west-1' },
    { partition: 'aws-iso', region: 'us-iso-east-1' },
    { partition: 'aws-iso-b', region: 'us-isob-east-1' },
  ])('accepts the $partition partition', ({ partition, region }) => {
    expect(extractProfileEntityId(profileArn({ partition, region }))).toEqual({
      status: 'ok',
      profileEntityId: 'a1b2c3d4e5f6',
    });
  });

  it.each([
    { form: 'a generated id of 12 lowercase letters and digits', id: 'x9y8z7w6v5u4' },
    { form: 'a hyphenated id, as the registry seed tests use', id: 'profile-entity-1' },
    { form: 'an id with upper case and a period', id: 'Ab.C-9' },
    { form: 'an id of 1 character', id: 'a' },
    { form: 'an id of 64 characters', id: 'a'.repeat(64) },
  ])('returns $form verbatim', ({ id }) => {
    expect(extractProfileEntityId(profileArn({ id }))).toEqual({
      status: 'ok',
      profileEntityId: id,
    });
  });

  it.each([
    { form: 'an empty string', modelId: '' },
    { form: 'a foundation-model ID', modelId: 'anthropic.claude-3-5-sonnet-20240620-v1:0' },
    {
      form: 'a cross-region inference profile ID',
      modelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
    },
    { form: 'a bare profile entity ID', modelId: 'a1b2c3d4e5f6' },
    {
      form: 'a foundation-model ARN',
      modelId:
        'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-sonnet-20240620-v1:0',
    },
    {
      form: 'a system-defined inference profile ARN',
      modelId: profileArn({
        resourceType: 'inference-profile',
        id: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
      }),
    },
    {
      form: 'a system-defined inference profile ARN with an id of the application form',
      modelId: profileArn({ resourceType: 'inference-profile' }),
    },
    { form: 'a provisioned model ARN', modelId: profileArn({ resourceType: 'provisioned-model' }) },
    {
      form: 'a plural resource type',
      modelId: profileArn({ resourceType: 'application-inference-profiles' }),
    },
    { form: 'another service', modelId: profileArn({ service: 'bedrock-agentcore' }) },
    { form: 'an upper-case ARN', modelId: SPIKE_MODEL_ID.toUpperCase() },
    {
      form: 'a resource type with no slash and no id',
      modelId: 'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile',
    },
    { form: 'a trailing slash and no id', modelId: profileArn({ id: '' }) },
    { form: 'a trailing slash after the id', modelId: profileArn({ id: 'a1b2c3d4e5f6/' }) },
    { form: 'an extra path segment', modelId: profileArn({ id: 'a1b2c3d4e5f6/extra' }) },
    { form: 'an empty path segment before the id', modelId: profileArn({ id: '/a1b2c3d4e5f6' }) },
    { form: 'a colon in the id', modelId: profileArn({ id: 'a1b2c3d4e5f6:0' }) },
    { form: 'whitespace in the id', modelId: profileArn({ id: 'a1b2c3 d4e5f6' }) },
    { form: 'an id of 65 characters', modelId: profileArn({ id: 'a'.repeat(65) }) },
    { form: 'leading whitespace', modelId: ` ${SPIKE_MODEL_ID}` },
    { form: 'trailing whitespace', modelId: `${SPIKE_MODEL_ID} ` },
    { form: 'a trailing newline', modelId: `${SPIKE_MODEL_ID}\n` },
    { form: 'an unknown partition', modelId: profileArn({ partition: 'aws-xx' }) },
    { form: 'an empty partition', modelId: profileArn({ partition: '' }) },
    { form: 'an empty region', modelId: profileArn({ region: '' }) },
    { form: 'a region of 21 characters', modelId: profileArn({ region: 'a'.repeat(21) }) },
    { form: 'an 11-digit account', modelId: profileArn({ account: '11111111111' }) },
    { form: 'a 13-digit account', modelId: profileArn({ account: '1111111111111' }) },
    { form: 'a non-numeric account', modelId: profileArn({ account: 'REDACTED' }) },
    { form: 'an empty account', modelId: profileArn({ account: '' }) },
    {
      form: 'an IAM resource wildcard',
      modelId: 'arn:aws:bedrock:*:*:application-inference-profile/*',
    },
  ])('returns malformed for $form', ({ modelId }) => {
    expect(extractProfileEntityId(modelId)).toEqual({ status: 'malformed' });
  });

  it('returns malformed for a long input that fails at its last character', () => {
    // A pattern with nested quantifiers over the id would backtrack exponentially here.
    const modelId = profileArn({ id: `${'a'.repeat(100_000)}:` });
    expect(extractProfileEntityId(modelId)).toEqual({ status: 'malformed' });
  });
});
