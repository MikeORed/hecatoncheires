/**
 * Result of `extractProfileEntityId`. `malformed` is the typed skip result of Requirement 11.1:
 * the record is skipped with the `malformed` value of `SKIP_REASONS`.
 */
export type ProfileIdResult = { status: 'ok'; profileEntityId: string } | { status: 'malformed' };

/**
 * The partitions in the Bedrock API reference pattern of `inferenceProfileArn`
 * (`arn:aws(|-us-gov|-cn|-iso|-iso-b):bedrock:...`).
 */
const PARTITION = 'aws(?:-cn|-us-gov|-iso|-iso-b)?';

/** The API pattern of the region (`[0-9a-z-]{0,20}`), made non-empty. */
const REGION = '[a-z0-9-]{1,20}';

const ACCOUNT = '[0-9]{12}';

/** The API pattern of `inferenceProfileId` (`[a-zA-Z0-9-:.]+`, 1 to 64 characters) without `:`. */
const PROFILE_ENTITY_ID = '[A-Za-z0-9.-]{1,64}';

const APPLICATION_INFERENCE_PROFILE_ARN = new RegExp(
  `^arn:${PARTITION}:bedrock:${REGION}:${ACCOUNT}:application-inference-profile/(${PROFILE_ENTITY_ID})$`,
);

/**
 * Extracts the Profile_Entity_Id from the `modelId` of an Invocation_Log_Record
 * (Requirement 11.1). Returns `ok` with the last path segment when `modelId` is an application
 * inference profile ARN, and `malformed` for every other string.
 *
 * An application inference profile ARN is a string that, as a whole, has the form
 * `arn:{partition}:bedrock:{region}:{account}:application-inference-profile/{id}`, where:
 *
 * - `partition` is `aws`, `aws-cn`, `aws-us-gov`, `aws-iso`, or `aws-iso-b`, the partitions that
 *   the Bedrock API reference lists for inference profile ARNs. A partition that Bedrock adds to
 *   that list needs adding here.
 * - `region` is 1 to 20 lowercase letters, digits, and hyphens. The API pattern also allows an
 *   empty region, but application inference profiles are regional.
 * - `account` is 12 digits.
 * - `id` is 1 to 64 letters, digits, periods, and hyphens: the API pattern of
 *   `inferenceProfileId` without `:`. The id therefore holds no `/`, `:`, or whitespace.
 *
 * The ids that Bedrock generated in the spike have 12 lowercase letters and digits (sanitized to
 * `a1b2c3d4e5f6` in the fixtures). The id alphabet is the documented one rather than that observed
 * form, so that a change in generated ids within the documented pattern does not turn every
 * record into a `malformed` skip. An id that no registry row has resolves to `unknown-profile`
 * instead.
 *
 * Matching is case-sensitive and trims nothing. Foundation-model IDs (`anthropic.claude-...`),
 * cross-region inference profile IDs (`us.anthropic.claude-...`), foundation-model ARNs,
 * system-defined `inference-profile/` ARNs, other services and resource types, wildcards, an
 * empty id (a trailing slash), extra path segments, and surrounding whitespace are all
 * `malformed`.
 *
 * The id is returned verbatim, so it equals the registry `profileEntityId` of the same profile.
 * `AgentConfigStack` passes the `InferenceProfileId` attribute of each
 * `CfnApplicationInferenceProfile`, through `AgentPolicyModulator`, to the registry seed handler,
 * which writes it to the `PROFILE#{entityId}` rows that `getByProfileEntityId` queries. That
 * attribute is the last path segment of the profile ARN: the spike found the ARN suffix of the
 * dev profile equal to its registry `profileEntityId` and to the `ModelId` dimension value of its
 * `AWS/Bedrock` metrics.
 *
 * Pure and total: returns a result for every string and does not throw. The pattern is anchored
 * at both ends, every quantifier is bounded, and none is nested, so matching cannot backtrack
 * catastrophically.
 */
export function extractProfileEntityId(modelId: string): ProfileIdResult {
  const match = APPLICATION_INFERENCE_PROFILE_ARN.exec(modelId);
  return match === null ? { status: 'malformed' } : { status: 'ok', profileEntityId: match[1] };
}
