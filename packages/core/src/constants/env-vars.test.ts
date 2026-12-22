import { describe, expect, it } from 'vitest';
import { EnvVar } from './env-vars.js';

describe('EnvVar', () => {
  it('defines the AppConfig and stage variable names with values equal to their keys', () => {
    expect(EnvVar.APPCONFIG_APPLICATION_ID).toBe('APPCONFIG_APPLICATION_ID');
    expect(EnvVar.APPCONFIG_ENVIRONMENT_ID).toBe('APPCONFIG_ENVIRONMENT_ID');
    expect(EnvVar.STAGE).toBe('STAGE');
  });

  it('defines the telemetry config and archive bucket variable names', () => {
    expect(EnvVar.TELEMETRY_CONFIG).toBe('TELEMETRY_CONFIG');
    expect(EnvVar.ARCHIVE_BUCKET_NAME).toBe('ARCHIVE_BUCKET_NAME');
  });

  it('defines the invocation store variable names', () => {
    expect(EnvVar.INVOCATION_STORE_TABLE_NAME).toBe('INVOCATION_STORE_TABLE_NAME');
    expect(EnvVar.INVOCATION_STORE_RETENTION_DAYS).toBe('INVOCATION_STORE_RETENTION_DAYS');
  });

  it('keeps every member value equal to its key and values unique', () => {
    const entries = Object.entries(EnvVar);
    for (const [key, value] of entries) {
      expect(value).toBe(key);
    }
    expect(new Set(entries.map(([, v]) => v)).size).toBe(entries.length);
  });
});
