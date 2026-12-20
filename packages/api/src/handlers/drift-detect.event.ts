import { EnvVar, createDriftDetectedEvent } from '@hecaton/core';
import { getDriftDependencies } from '../shared/dependencies.js';

/**
 * CloudTrail IAM mutation event shape delivered via EventBridge.
 * Only the fields used by this handler are typed.
 */
export interface DriftDetectEvent {
  detail: {
    eventName: string;
    eventTime: string;
    userIdentity: {
      arn: string;
      type: string;
    };
    requestParameters: {
      roleName: string;
      policyName?: string;
      policyArn?: string;
    };
  };
}

/**
 * Extracts the IAM role name from an ARN.
 * Handles two formats:
 * - IAM role: arn:aws:iam::ACCOUNT:role/ROLE_NAME
 * - STS assumed-role: arn:aws:sts::ACCOUNT:assumed-role/ROLE_NAME/SESSION
 *
 * Returns undefined if the ARN does not match either format.
 */
function extractRoleName(arn: string): string | undefined {
  // IAM role format: arn:aws:iam::ACCOUNT:role/ROLE_NAME
  const iamMatch = arn.match(/^arn:aws:iam::[^:]*:role\/(.+)$/);
  if (iamMatch) {
    return iamMatch[1];
  }

  // STS assumed-role format: arn:aws:sts::ACCOUNT:assumed-role/ROLE_NAME/SESSION
  const stsMatch = arn.match(/^arn:aws:sts::[^:]*:assumed-role\/([^/]+)\//);
  if (stsMatch) {
    return stsMatch[1];
  }

  return undefined;
}

/**
 * Determines whether the modifier ARN is a known platform principal.
 * Extracts the role name from the modifier ARN and checks if it matches
 * any role name extracted from the known principals list.
 *
 * Exported for independent testing (property-based tests).
 */
export function isKnownPrincipal(modifierArn: string, knownPrincipals: string[]): boolean {
  const modifierRole = extractRoleName(modifierArn);
  if (!modifierRole) {
    return false;
  }

  for (const principal of knownPrincipals) {
    const principalRole = extractRoleName(principal);
    if (principalRole && principalRole === modifierRole) {
      return true;
    }
  }

  return false;
}

/**
 * Parses the KNOWN_PRINCIPALS environment variable.
 * Returns an empty array if the value is missing or not valid JSON.
 */
function parseKnownPrincipals(): string[] {
  const raw = process.env[EnvVar.KNOWN_PRINCIPALS];
  if (!raw) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.error('KNOWN_PRINCIPALS is not a JSON array', { value: raw });
      return [];
    }
    return parsed as string[];
  } catch (err) {
    console.error('Failed to parse KNOWN_PRINCIPALS', {
      value: raw,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Paths of the fields that the `drift.detected` detail requires and that are missing from the
 * event or are not strings. The CloudTrail events that the deployed rule delivers hold all three as
 * strings; a direct invocation may not, and may also omit `requestParameters`.
 */
function invalidRequiredFields(detail: DriftDetectEvent['detail']): string[] {
  const required: Record<string, unknown> = {
    'requestParameters.roleName': detail.requestParameters?.roleName,
    eventName: detail.eventName,
    eventTime: detail.eventTime,
  };
  return Object.keys(required).filter((path) => typeof required[path] !== 'string');
}

export async function handler(event: DriftDetectEvent): Promise<void> {
  // 1. Gracefully handle missing userIdentity.arn
  const modifierArn = event.detail?.userIdentity?.arn;
  if (!modifierArn) {
    console.warn('Skipping drift event: missing userIdentity.arn', JSON.stringify(event));
    return;
  }

  // 2. Skip, as step 1 does, an event without the string fields that the drift.detected detail
  //    requires, so the factory below does not reject it. Only a direct invocation gets here: the
  //    deployed rule matches only events whose roleName has the stage prefix. The warning lists the
  //    field names and holds no request content.
  const invalidFields = invalidRequiredFields(event.detail);
  if (invalidFields.length > 0) {
    console.warn('Skipping drift event: missing or non-string fields', { fields: invalidFields });
    return;
  }

  // 3. Parse known principals from environment
  const knownPrincipals = parseKnownPrincipals();

  // 4. If modifier is a known platform principal, take no action
  if (isKnownPrincipal(modifierArn, knownPrincipals)) {
    return;
  }

  // 5. Unknown principal — emit drift.detected event. The handler sends no notification itself:
  //    the Ops_Bus rule for drift.detected delivers it. An emit failure propagates so that the
  //    asynchronous invocation retries.
  const deps = getDriftDependencies();
  const { eventName, eventTime, requestParameters } = event.detail;
  const roleName = requestParameters.roleName;

  // The factory takes the source and detail type from the Source_Constants. Step 2 checked the
  // fields it requires; a policyName or policyArn that is present but not a string still makes it
  // throw ValidationError. Empty policy fields stay out of the detail.
  await deps.busEmitter.emit(
    createDriftDetectedEvent({
      roleName,
      modifyingPrincipalArn: modifierArn,
      apiAction: eventName,
      timestamp: eventTime,
      ...(requestParameters.policyName && { policyName: requestParameters.policyName }),
      ...(requestParameters.policyArn && { policyArn: requestParameters.policyArn }),
    }),
  );
}
