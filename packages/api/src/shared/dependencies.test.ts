import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EnvVar, InternalError } from '@hecaton/core';

import {
  getBreakerDependencies,
  getDependencies,
  getDriftDependencies,
  getMetricEmitter,
  getRuntimeTunablesReader,
  resetDependencies,
} from './dependencies.js';

const TUNABLES_VARS = [
  EnvVar.APPCONFIG_APPLICATION_ID,
  EnvVar.APPCONFIG_ENVIRONMENT_ID,
  EnvVar.STAGE,
] as const;

const ORIGINAL_ENV = { ...process.env };

function setTunablesEnv(): void {
  process.env[EnvVar.APPCONFIG_APPLICATION_ID] = 'app123';
  process.env[EnvVar.APPCONFIG_ENVIRONMENT_ID] = 'env123';
  process.env[EnvVar.STAGE] = 'dev';
}

describe('dependencies container', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    for (const v of TUNABLES_VARS) delete process.env[v];
    process.env.AWS_REGION = 'us-east-1';
    resetDependencies();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    resetDependencies();
  });

  describe('getRuntimeTunablesReader', () => {
    it('returns a cached reader when all variables are set', () => {
      setTunablesEnv();
      const reader = getRuntimeTunablesReader();
      expect(typeof reader.getTunables).toBe('function');
      expect(getRuntimeTunablesReader()).toBe(reader);
    });

    it('rebuilds after resetDependencies', () => {
      setTunablesEnv();
      const first = getRuntimeTunablesReader();
      resetDependencies();
      expect(getRuntimeTunablesReader()).not.toBe(first);
    });

    it.each(TUNABLES_VARS)('throws InternalError naming %s when it is missing', (missing) => {
      setTunablesEnv();
      delete process.env[missing];
      let caught: unknown;
      try {
        getRuntimeTunablesReader();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(InternalError);
      expect((caught as InternalError).message).toContain(missing);
    });
  });

  describe('getMetricEmitter', () => {
    it('returns a cached emitter with no environment variables set', () => {
      const emitter = getMetricEmitter();
      expect(typeof emitter.emit).toBe('function');
      expect(getMetricEmitter()).toBe(emitter);
    });

    it('rebuilds after resetDependencies', () => {
      const first = getMetricEmitter();
      resetDependencies();
      expect(getMetricEmitter()).not.toBe(first);
    });

    it('is not constructed by the existing factories', () => {
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';

      const deps = getBreakerDependencies();
      getDriftDependencies();

      expect(Object.keys(deps)).not.toContain('metricEmitter');
      // A fresh emitter is built on first request, so none was cached by the factories above.
      const emitter = getMetricEmitter();
      expect(getMetricEmitter()).toBe(emitter);
    });
  });

  describe('existing factories', () => {
    it('succeed with only their original variables', () => {
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';

      expect(() => getDependencies()).not.toThrow();
      expect(() => getBreakerDependencies()).not.toThrow();
      expect(() => getDriftDependencies()).not.toThrow();
    });

    it('build the breaker and drift dependencies without SNS_TOPIC_ARN and with no SNS notifier', () => {
      delete process.env[EnvVar.SNS_TOPIC_ARN];
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';

      expect(Object.keys(getBreakerDependencies()).sort()).toEqual([
        'agentRegistry',
        'busEmitter',
        'grantLedger',
        'operatingPolicy',
      ]);
      expect(Object.keys(getDriftDependencies())).toEqual(['busEmitter']);
    });
  });
});
