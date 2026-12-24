import { ValidationError } from '@hecaton/core';

/** The configuration item of an AWS::IAM::Role, as the use-case reads it. */
export interface ConfigItemInput {
  readonly resultToken: string;
  /** The IAM role id. */
  readonly resourceId: string;
  readonly roleName: string;
  /** `configurationItemStatus`, for example `OK` or `ResourceDeleted`. */
  readonly status: string;
  readonly captureTime: string;
  readonly tags: Record<string, string>;
  readonly permissionsBoundaryArn: string | undefined;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v !== '';

/**
 * Sets an own data property. A plain `tags[key] = value` with the key `__proto__` runs the
 * prototype setter and drops the tag; defineProperty keeps it.
 */
function setTag(tags: Record<string, string>, key: string, value: string): void {
  Object.defineProperty(tags, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Maps the event that AWS Config sends to a custom rule to a `ConfigItemInput`.
 *
 * - `invokingEvent` is a JSON string.
 * - Tags are read from `configurationItem.tags` or, when absent, `configuration.tags`, as a map or
 *   as a list of `{ key, value }`.
 * - The boundary is `configuration.permissionsBoundary.permissionsBoundaryArn` (or a plain string).
 *
 * Throws `ValidationError` with `details.fields`, the paths that failed. No value is included.
 */
export function toConfigItemInput(event: unknown): ConfigItemInput {
  const fields: string[] = [];
  const fail = (path: string): void => {
    fields.push(path);
  };
  const fall = (): never => {
    throw new ValidationError('Invalid AWS Config rule event', { fields });
  };

  if (!isObj(event)) {
    fail('event');
    return fall();
  }
  const resultToken = event['resultToken'];
  if (!isNonEmptyString(resultToken)) fail('resultToken');

  let invoking: unknown = event['invokingEvent'];
  if (typeof invoking === 'string') {
    try {
      invoking = JSON.parse(invoking);
    } catch {
      invoking = undefined;
    }
  } else {
    invoking = undefined;
  }
  if (!isObj(invoking)) {
    fail('invokingEvent');
    return fall();
  }
  const item = invoking['configurationItem'];
  if (!isObj(item)) {
    fail('invokingEvent.configurationItem');
    return fall();
  }

  const resourceId = item['resourceId'];
  if (!isNonEmptyString(resourceId)) fail('invokingEvent.configurationItem.resourceId');
  const status = item['configurationItemStatus'];
  if (!isNonEmptyString(status)) fail('invokingEvent.configurationItem.configurationItemStatus');
  const captureTime = item['configurationItemCaptureTime'];
  if (!isNonEmptyString(captureTime) || Number.isNaN(Date.parse(captureTime))) {
    fail('invokingEvent.configurationItem.configurationItemCaptureTime');
  }

  const configuration = isObj(item['configuration']) ? item['configuration'] : undefined;
  const cfgName = configuration?.['roleName'];
  const roleName = cfgName ?? item['resourceName'];
  if (!isNonEmptyString(roleName)) {
    fail(
      cfgName !== undefined && cfgName !== null
        ? 'invokingEvent.configurationItem.configuration.roleName'
        : 'invokingEvent.configurationItem.resourceName',
    );
  }

  const tagsPath = 'invokingEvent.configurationItem.tags';
  const tagSource = item['tags'] ?? configuration?.['tags'];
  const tags: Record<string, string> = {};
  if (tagSource === undefined || tagSource === null) {
    // A role with no tags.
  } else if (Array.isArray(tagSource)) {
    tagSource.forEach((entry, i) => {
      if (!isObj(entry) || !isNonEmptyString(entry['key']) || typeof entry['value'] !== 'string') {
        fail(`${tagsPath}[${i}]`);
        return;
      }
      setTag(tags, entry['key'], entry['value']);
    });
  } else if (isObj(tagSource)) {
    for (const [key, value] of Object.entries(tagSource)) {
      if (typeof value !== 'string') {
        fail(`${tagsPath}[${key}]`);
        continue;
      }
      setTag(tags, key, value);
    }
  } else {
    fail(tagsPath);
  }

  let permissionsBoundaryArn: string | undefined;
  const boundary = configuration?.['permissionsBoundary'];
  if (typeof boundary === 'string') {
    permissionsBoundaryArn = boundary === '' ? undefined : boundary;
  } else if (isObj(boundary)) {
    const arn = boundary['permissionsBoundaryArn'];
    if (arn === undefined || arn === null) {
      permissionsBoundaryArn = undefined;
    } else if (typeof arn === 'string') {
      permissionsBoundaryArn = arn === '' ? undefined : arn;
    } else {
      fail(
        'invokingEvent.configurationItem.configuration.permissionsBoundary.permissionsBoundaryArn',
      );
    }
  } else if (boundary !== undefined && boundary !== null) {
    fail('invokingEvent.configurationItem.configuration.permissionsBoundary');
  }

  if (fields.length > 0) return fall();

  return {
    resultToken: resultToken as string,
    resourceId: resourceId as string,
    roleName: roleName as string,
    status: status as string,
    captureTime: captureTime as string,
    tags,
    permissionsBoundaryArn,
  };
}
