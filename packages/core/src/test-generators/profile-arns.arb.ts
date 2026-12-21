import fc from 'fast-check';

const arbRegion = fc.constantFrom('us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-2');

/**
 * Arbitrary for one well-formed application inference profile ARN:
 * `arn:aws:bedrock:{region}:{12-digit account}:application-inference-profile/{12-char id}`.
 */
export const arbInferenceProfileArn: fc.Arbitrary<string> = fc
  .tuple(arbRegion, fc.stringMatching(/^[0-9]{12}$/), fc.stringMatching(/^[a-z0-9]{12}$/))
  .map(
    ([region, account, id]) =>
      `arn:aws:bedrock:${region}:${account}:application-inference-profile/${id}`,
  );

/**
 * Arbitrary for one to four distinct, well-formed inference profile ARNs, the shape of an agent's
 * `profileArns` assembly context. Distinct by value; the order is random.
 */
export const arbProfileArns: fc.Arbitrary<string[]> = fc.uniqueArray(arbInferenceProfileArn, {
  minLength: 1,
  maxLength: 4,
});
