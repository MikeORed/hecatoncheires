import { ValidationError } from '@hecaton/core';
import { describe, expect, it } from 'vitest';
import { toConfigItemInput } from './config-item.dto.js';

const BOUNDARY = 'arn:aws:iam::123456789012:policy/boundary';

function event(
  itemOverrides: Record<string, unknown> = {},
  configuration: Record<string, unknown> = {},
  top: Record<string, unknown> = {},
): Record<string, unknown> {
  const item = {
    configurationItemStatus: 'OK',
    resourceId: 'AROAEXAMPLE',
    resourceType: 'AWS::IAM::Role',
    resourceName: 'hecaton-dev-a-agent-role',
    configurationItemCaptureTime: '2026-01-01T00:00:00.000Z',
    tags: { 'hecatoncheires:managed': 'true' },
    configuration: {
      roleName: 'hecaton-dev-a-agent-role',
      permissionsBoundary: { permissionsBoundaryArn: BOUNDARY, permissionsBoundaryType: 'Policy' },
      ...configuration,
    },
    ...itemOverrides,
  };
  return {
    resultToken: 'tok',
    invokingEvent: JSON.stringify({
      configurationItem: item,
      messageType: 'ConfigurationItemChangeNotification',
    }),
    ...top,
  };
}

function fieldsOf(fn: () => unknown): { fields: string[]; text: string } {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    const e = err as ValidationError;
    return {
      fields: (e.details?.['fields'] as string[]) ?? [],
      text: JSON.stringify({ m: e.message, d: e.details }),
    };
  }
  throw new Error('expected a throw');
}

describe('toConfigItemInput', () => {
  it('maps a well-formed item with tags as a map', () => {
    expect(toConfigItemInput(event())).toEqual({
      resultToken: 'tok',
      resourceId: 'AROAEXAMPLE',
      roleName: 'hecaton-dev-a-agent-role',
      status: 'OK',
      captureTime: '2026-01-01T00:00:00.000Z',
      tags: { 'hecatoncheires:managed': 'true' },
      permissionsBoundaryArn: BOUNDARY,
    });
  });

  it.each(['map', 'list'])('keeps a tag named __proto__ (%s)', (shape) => {
    const tags =
      shape === 'map'
        ? JSON.parse('{"__proto__":"x","a":"1"}')
        : [
            { key: '__proto__', value: 'x' },
            { key: 'a', value: '1' },
          ];
    const out = toConfigItemInput(event({ tags }));
    expect(Object.keys(out.tags).sort()).toEqual(['__proto__', 'a']);
    expect(Object.getOwnPropertyDescriptor(out.tags, '__proto__')?.value).toBe('x');
    expect(Object.getPrototypeOf(out.tags)).toBe(Object.prototype);
  });
  it('maps tags given as a list of key/value pairs', () => {
    const out = toConfigItemInput(
      event(
        { tags: undefined },
        {
          tags: [
            { key: 'a', value: '1' },
            { key: 'b', value: '' },
          ],
        },
      ),
    );
    expect(out.tags).toEqual({ a: '1', b: '' });
  });

  it('treats absent tags and an absent boundary as empty', () => {
    const out = toConfigItemInput(event({ tags: undefined }, { permissionsBoundary: undefined }));
    expect(out.tags).toEqual({});
    expect(out.permissionsBoundaryArn).toBeUndefined();
  });

  it('falls back to resourceName when the configuration has no roleName', () => {
    expect(toConfigItemInput(event({}, { roleName: undefined })).roleName).toBe(
      'hecaton-dev-a-agent-role',
    );
  });

  it.each([
    ['a numeric', 42],
    ['an empty string', ''],
  ])('reports the configuration.roleName path for %s roleName', (_label, roleName) => {
    const { fields, text } = fieldsOf(() => toConfigItemInput(event({}, { roleName })));
    expect(fields).toEqual(['invokingEvent.configurationItem.configuration.roleName']);
    expect(text).not.toContain('42');
  });

  it('reports the resourceName path when roleName is absent and resourceName is bad', () => {
    const { fields } = fieldsOf(() =>
      toConfigItemInput(event({ resourceName: '' }, { roleName: undefined })),
    );
    expect(fields).toEqual(['invokingEvent.configurationItem.resourceName']);
  });

  it('accepts an absent roleName with a valid resourceName', () => {
    const out = toConfigItemInput(event({ resourceName: 'valid-name' }, { roleName: undefined }));
    expect(out.roleName).toBe('valid-name');
  });

  it('names field paths and leaks no value when invokingEvent is not JSON', () => {
    const { fields, text } = fieldsOf(() =>
      toConfigItemInput({ resultToken: 'tok', invokingEvent: 'secret-not-json' }),
    );
    expect(fields).toEqual(['invokingEvent']);
    expect(text).not.toContain('secret-not-json');
  });

  it('collects every failed path and no value', () => {
    const { fields, text } = fieldsOf(() =>
      toConfigItemInput(
        event(
          { resourceId: '', tags: { k: 42 }, configurationItemCaptureTime: 'SECRETTIME' },
          {},
          { resultToken: undefined },
        ),
      ),
    );
    expect(fields).toEqual([
      'resultToken',
      'invokingEvent.configurationItem.resourceId',
      'invokingEvent.configurationItem.configurationItemCaptureTime',
      'invokingEvent.configurationItem.tags[k]',
    ]);
    expect(text).not.toContain('SECRETTIME');
  });

  it('rejects a non-object event', () => {
    expect(fieldsOf(() => toConfigItemInput('x')).fields).toEqual(['event']);
  });
});
