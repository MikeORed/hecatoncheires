import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvVar, TELEMETRY_LIMITS, parseTelemetryConfig } from '@hecaton/core';
import { describe, expect, it } from 'vitest';
import { MAX_ALARM_WAITS, MAX_SYNTHETIC_RECORDS } from '../live/budget.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '..', 'live', 'fixtures', 'itest-telemetry-config.json');
const CDK_LIB = resolve(here, '..', '..', 'packages', 'cdk', 'lib');

type ParsedConfig = Extract<ReturnType<typeof parseTelemetryConfig>, { status: 'ok' }>['value'];

// The CDK package is not a dependency of the root test project, so its source is loaded by path.
const cdkModule = async <T>(relative: string): Promise<T> =>
  (await import(/* @vite-ignore */ join(CDK_LIB, relative))) as T;

const document: unknown = JSON.parse(readFileSync(FIXTURE, 'utf8'));

describe('live itest Telemetry_Config fixture', () => {
  it('parses with parseTelemetryConfig and declares the two itest tools', () => {
    const result = parseTelemetryConfig(document);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.value.sensitiveTools).toEqual([
      { pattern: 'itest-trip-tool', action: 'trip' },
      { pattern: 'itest-notify-tool', action: 'notify' },
    ]);
  });

  it('passes assertDetectionConfig for an agent config on the itest stage', async () => {
    const result = parseTelemetryConfig(document);
    if (result.status !== 'ok') throw new Error('fixture does not parse');
    const { assertDetectionConfig } = await cdkModule<{
      assertDetectionConfig: (c: ParsedConfig, names: string[], stage: string) => void;
    }>('config/telemetry-config.ts');
    expect(() => assertDetectionConfig(result.value, ['itest-config'], 'itest')).not.toThrow();
  });

  it('fits the Lambda environment limit', async () => {
    const result = parseTelemetryConfig(document);
    if (result.status !== 'ok') throw new Error('fixture does not parse');
    const json = JSON.stringify(result.value);
    const { assertLambdaEnvironmentSize } = await cdkModule<{
      assertLambdaEnvironmentSize: (env: Record<string, string>) => void;
    }>('constructs/telemetry-pipeline.construct.ts');
    // The other variables are bounded by ARN and table-name lengths; 1 KB covers them.
    const environment = { [EnvVar.TELEMETRY_CONFIG]: json, OTHER_VARIABLES: 'x'.repeat(1024) };
    expect(() => assertLambdaEnvironmentSize(environment)).not.toThrow();
    expect(Buffer.byteLength(json)).toBeLessThan(TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes);
  }, 60000);

  it('keeps the live detection budget fixed', () => {
    expect(MAX_SYNTHETIC_RECORDS).toBe(60);
    expect(MAX_ALARM_WAITS).toBe(4);
  });
});
