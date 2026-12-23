import { ValidationError } from '@hecaton/core';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { toConfigItemInput } from './config-item.dto.js';

const ROLE_NAME_PATH = 'invokingEvent.configurationItem.configuration.roleName';
const RESOURCE_NAME_PATH = 'invokingEvent.configurationItem.resourceName';

function event(
  resourceName: unknown,
  configuration: Record<string, unknown>,
): Record<string, unknown> {
  const item = {
    configurationItemStatus: 'OK',
    resourceId: 'AROAEXAMPLE',
    resourceType: 'AWS::IAM::Role',
    resourceName,
    configurationItemCaptureTime: '2026-01-01T00:00:00.000Z',
    tags: { 'hecatoncheires:managed': 'true' },
    configuration,
  };
  return {
    resultToken: 'tok',
    invokingEvent: JSON.stringify({
      configurationItem: item,
      messageType: 'ConfigurationItemChangeNotification',
    }),
  };
}

function fieldsOf(input: unknown): string[] {
  try {
    toConfigItemInput(input);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return (err.details?.['fields'] as string[]) ?? [];
  }
  throw new Error('expected a throw');
}

/** A JSON-representable value that is not a non-empty string and not null/undefined. */
const badPresent = fc.oneof(
  fc.constant(''),
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.boolean(),
  fc.array(fc.string(), { maxLength: 3 }),
  fc.dictionary(fc.string({ maxLength: 5 }), fc.string({ maxLength: 5 }), { maxKeys: 3 }),
);

/** A bad resourceName: the same, or absent/null. */
const badResourceName = fc.oneof(badPresent, fc.constant(undefined), fc.constant(null));

describe('Property 8: the mapper names the role name field it read', () => {
  /** **Validates: Requirements 4.5, 4.6** */
  it('reports configuration.roleName when a bad roleName is present', () => {
    fc.assert(
      fc.property(badPresent, fc.oneof(fc.string({ minLength: 1 }), badResourceName), (bad, rn) => {
        const fields = fieldsOf(event(rn, { roleName: bad }));
        return fields.length === 1 && fields[0] === ROLE_NAME_PATH;
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 4.5, 4.6** */
  it('reports resourceName when roleName is absent and resourceName is bad', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(undefined), fc.constant(null)),
        badResourceName,
        (absent, bad) => {
          const fields = fieldsOf(event(bad, { roleName: absent }));
          return fields.length === 1 && fields[0] === RESOURCE_NAME_PATH;
        },
      ),
      { numRuns: 100 },
    );
  });
});
