import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EnvVar, InternalError } from '@hecaton/core';

import {
  getBreakerDependencies,
  getDependencies,
  getDriftDependencies,
  getEnrichmentDependencies,
  getInvocationQueryDependencies,
  getMetricEmitter,
  getRearmDependencies,
  getBreakerStateDependencies,
  getRoleDriftDependencies,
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

    it('is shared by the breaker dependencies and absent from the drift dependencies', () => {
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';
      process.env[EnvVar.STAGE] = 'dev';

      const deps = getBreakerDependencies();

      expect(Object.keys(getDriftDependencies())).not.toContain('metricEmitter');
      // The breaker and grant/revoke dependencies share the one cached emitter.
      expect(deps.metricEmitter).toBe(getMetricEmitter());
    });
  });

  describe('existing factories', () => {
    it('succeed with only their original variables', () => {
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';
      process.env[EnvVar.STAGE] = 'dev';

      expect(() => getDependencies()).not.toThrow();
      expect(() => getBreakerDependencies()).not.toThrow();
      expect(() => getDriftDependencies()).not.toThrow();
    });

    it('getDependencies fails fast when STAGE is missing', () => {
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';
      delete process.env[EnvVar.STAGE];
      try {
        expect(() => getDependencies()).toThrow(EnvVar.STAGE);
      } finally {
        process.env[EnvVar.STAGE] = 'dev';
      }
    });
    it('build the breaker and drift dependencies without SNS_TOPIC_ARN and with no SNS notifier', () => {
      delete process.env[EnvVar.SNS_TOPIC_ARN];
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';
      process.env[EnvVar.STAGE] = 'dev';

      expect(Object.keys(getBreakerDependencies()).sort()).toEqual([
        'agentRegistry',
        'busEmitter',
        'grantLedger',
        'metricEmitter',
        'operatingPolicy',
        'stage',
      ]);
      expect(Object.keys(getDriftDependencies())).toEqual(['busEmitter']);
    });
  });

  describe('getRoleDriftDependencies', () => {
    const BUS = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';

    it('returns the emitter, reporter and stage, cached, and rebuilds after reset', () => {
      process.env[EnvVar.OPS_BUS_ARN] = BUS;
      process.env[EnvVar.STAGE] = 'dev';
      const deps = getRoleDriftDependencies();
      expect(Object.keys(deps).sort()).toEqual(['busEmitter', 'reporter', 'stage']);
      expect(deps.stage).toBe('dev');
      expect(typeof deps.reporter.report).toBe('function');
      expect(getRoleDriftDependencies()).toBe(deps);
      resetDependencies();
      expect(getRoleDriftDependencies()).not.toBe(deps);
    });

    it.each([EnvVar.OPS_BUS_ARN, EnvVar.STAGE])(
      'throws InternalError naming %s when it is missing',
      (missing) => {
        process.env[EnvVar.OPS_BUS_ARN] = BUS;
        process.env[EnvVar.STAGE] = 'dev';
        delete process.env[missing];
        expect(() => getRoleDriftDependencies()).toThrow(missing);
      },
    );
  });

  describe('getRearmDependencies and getBreakerStateDependencies', () => {
    function setBaseEnv(): void {
      process.env[EnvVar.GRANT_LEDGER_TABLE_NAME] = 'ledger';
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';
      process.env[EnvVar.STAGE] = 'dev';
    }

    it('re-arm dependencies add only alarmState, are cached, and leave getDependencies unchanged', () => {
      setBaseEnv();
      const deps = getRearmDependencies();
      expect(Object.keys(deps).sort()).toEqual([
        'agentRegistry',
        'alarmState',
        'busEmitter',
        'grantLedger',
        'metricEmitter',
        'operatingPolicy',
        'stage',
      ]);
      expect(typeof deps.alarmState.getCompositeAlarmStates).toBe('function');
      expect(getRearmDependencies()).toBe(deps);
      expect(Object.keys(getDependencies())).not.toContain('alarmState');
    });

    it('re-arm dependencies fail fast when STAGE is missing', () => {
      setBaseEnv();
      delete process.env[EnvVar.STAGE];
      expect(() => getRearmDependencies()).toThrow(EnvVar.STAGE);
    });

    it('breaker state dependencies need only the registry table and STAGE', () => {
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.STAGE] = 'dev';
      const deps = getBreakerStateDependencies();
      expect(Object.keys(deps).sort()).toEqual(['agentRegistry', 'alarmState', 'stage']);
      expect(deps.stage).toBe('dev');
      expect(getBreakerStateDependencies()).toBe(deps);
    });

    it.each([EnvVar.AGENT_REGISTRY_TABLE_NAME, EnvVar.STAGE])(
      'breaker state dependencies throw InternalError naming %s when it is missing',
      (missing) => {
        process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
        process.env[EnvVar.STAGE] = 'dev';
        delete process.env[missing];
        expect(() => getBreakerStateDependencies()).toThrow(missing);
      },
    );

    it('rebuilds both after resetDependencies', () => {
      setBaseEnv();
      const rearm = getRearmDependencies();
      const state = getBreakerStateDependencies();
      resetDependencies();
      expect(getRearmDependencies()).not.toBe(rearm);
      expect(getBreakerStateDependencies()).not.toBe(state);
    });
  });

  describe('getEnrichmentDependencies', () => {
    const ENRICH_VARS = [
      EnvVar.AGENT_REGISTRY_TABLE_NAME,
      EnvVar.OPS_BUS_ARN,
      EnvVar.STAGE,
      EnvVar.TELEMETRY_CONFIG,
    ] as const;

    function config(sinks: {
      opsEvents?: boolean;
      canonicalArchive?: boolean;
      metrics?: boolean;
      invocationStore?: boolean | { required: boolean };
    }): string {
      return JSON.stringify({
        configVersion: 1,
        sinks: {
          opsEvents: { enabled: sinks.opsEvents ?? false },
          canonicalArchive: { enabled: sinks.canonicalArchive ?? false },
          metrics: { enabled: sinks.metrics ?? false, required: true },
          invocationStore:
            typeof sinks.invocationStore === 'object'
              ? { enabled: true, required: sinks.invocationStore.required }
              : { enabled: sinks.invocationStore ?? false },
        },
        metricProjections: [],
      });
    }

    function setEnrichEnv(telemetryConfig = config({ opsEvents: true })): void {
      process.env[EnvVar.AGENT_REGISTRY_TABLE_NAME] = 'registry';
      process.env[EnvVar.OPS_BUS_ARN] = 'arn:aws:events:us-east-1:123456789012:event-bus/ops';
      process.env[EnvVar.STAGE] = 'dev';
      process.env[EnvVar.STAGE] = 'dev';
      process.env[EnvVar.TELEMETRY_CONFIG] = telemetryConfig;
      delete process.env[EnvVar.ARCHIVE_BUCKET_NAME];
    }

    function catchError(fn: () => unknown): unknown {
      try {
        fn();
      } catch (e) {
        return e;
      }
      return undefined;
    }

    it.each(ENRICH_VARS)('throws InternalError naming %s when it is missing', (missing) => {
      setEnrichEnv();
      delete process.env[missing];
      const caught = catchError(getEnrichmentDependencies);
      expect(caught).toBeInstanceOf(InternalError);
      expect((caught as InternalError).message).toContain(missing);
    });

    it('throws InternalError when ARCHIVE_BUCKET_NAME is missing and the archive is enabled', () => {
      setEnrichEnv(config({ canonicalArchive: true }));
      const caught = catchError(getEnrichmentDependencies);
      expect(caught).toBeInstanceOf(InternalError);
      expect((caught as InternalError).message).toContain(EnvVar.ARCHIVE_BUCKET_NAME);
    });

    it('throws InternalError for a config that is not JSON', () => {
      setEnrichEnv('{nope');
      expect(catchError(getEnrichmentDependencies)).toBeInstanceOf(InternalError);
    });

    it('throws InternalError for a config that fails validation (no sink enabled)', () => {
      setEnrichEnv(config({}));
      const caught = catchError(getEnrichmentDependencies);
      expect(caught).toBeInstanceOf(InternalError);
      expect((caught as InternalError).message).toContain(EnvVar.TELEMETRY_CONFIG);
    });

    it('constructs only enabled sinks and does not need the bucket when the archive is off', () => {
      setEnrichEnv(config({ opsEvents: true, metrics: true }));
      const deps = getEnrichmentDependencies();
      expect(deps.sinks.map((s) => s.name)).toEqual(['ops-events', 'metrics']);
      expect(deps.stage).toBe('dev');
    });

    it('omits the ops-events sink when it is disabled and applies sink `required`', () => {
      setEnrichEnv(config({ canonicalArchive: true, metrics: true }));
      process.env[EnvVar.ARCHIVE_BUCKET_NAME] = 'archive';
      const deps = getEnrichmentDependencies();
      expect(deps.sinks.map((s) => [s.name, s.required])).toEqual([
        ['canonical-archive', false],
        ['metrics', true],
      ]);
    });

    it('shares the metric emitter and caches until reset', () => {
      setEnrichEnv();
      const deps = getEnrichmentDependencies();
      expect(deps.metricEmitter).toBe(getMetricEmitter());
      expect(getEnrichmentDependencies()).toBe(deps);
      resetDependencies();
      expect(getEnrichmentDependencies()).not.toBe(deps);
    });
    describe('invocation-store sink', () => {
      const RETENTION = EnvVar.INVOCATION_STORE_RETENTION_DAYS;

      function setStoreEnv(
        telemetryConfig = config({ opsEvents: true, invocationStore: true }),
      ): void {
        setEnrichEnv(telemetryConfig);
        process.env[EnvVar.INVOCATION_STORE_TABLE_NAME] = 'store';
        process.env[RETENTION] = '30';
      }

      it('adds the sink, required by default, when enabled', () => {
        setStoreEnv();
        const deps = getEnrichmentDependencies();
        expect(deps.sinks.map((s) => [s.name, s.required])).toEqual([
          ['ops-events', true],
          ['invocation-store', true],
        ]);
      });

      it('passes the policy required flag', () => {
        setStoreEnv(config({ opsEvents: true, invocationStore: { required: false } }));
        const deps = getEnrichmentDependencies();
        expect(deps.sinks.find((s) => s.name === 'invocation-store')?.required).toBe(false);
      });

      it('builds no sink and reads no store variable when disabled', () => {
        setEnrichEnv(config({ opsEvents: true, invocationStore: false }));
        delete process.env[EnvVar.INVOCATION_STORE_TABLE_NAME];
        delete process.env[RETENTION];
        const deps = getEnrichmentDependencies();
        expect(deps.sinks.map((s) => s.name)).toEqual(['ops-events']);
      });

      it('throws InternalError naming the table variable when it is missing', () => {
        setStoreEnv();
        delete process.env[EnvVar.INVOCATION_STORE_TABLE_NAME];
        const caught = catchError(getEnrichmentDependencies);
        expect(caught).toBeInstanceOf(InternalError);
        expect((caught as InternalError).message).toContain(EnvVar.INVOCATION_STORE_TABLE_NAME);
      });

      it('throws InternalError naming the retention variable when it is missing', () => {
        setStoreEnv();
        delete process.env[RETENTION];
        const caught = catchError(getEnrichmentDependencies);
        expect(caught).toBeInstanceOf(InternalError);
        expect((caught as InternalError).message).toContain(RETENTION);
      });

      it.each(['', '0', '-5', '1.5', 'abc', '30d', ' 30', '1e2', '99999999999999999999'])(
        'throws InternalError naming the variable and not the value for %j',
        (value) => {
          setStoreEnv();
          process.env[RETENTION] = value;
          const caught = catchError(getEnrichmentDependencies) as InternalError;
          expect(caught).toBeInstanceOf(InternalError);
          expect(caught.message).toContain(RETENTION);
          if (value !== '') {
            expect(caught.message).not.toContain(value);
            expect(JSON.stringify(caught.details ?? {})).not.toContain(value);
          }
        },
      );
    });
  });

  describe('getInvocationQueryDependencies', () => {
    it('needs only the table name and returns just the repository', () => {
      process.env[EnvVar.INVOCATION_STORE_TABLE_NAME] = 'store';
      delete process.env[EnvVar.INVOCATION_STORE_RETENTION_DAYS];
      const deps = getInvocationQueryDependencies();
      expect(Object.keys(deps)).toEqual(['invocationRepository']);
      expect(typeof deps.invocationRepository.listByConfigWindow).toBe('function');
      expect(getInvocationQueryDependencies()).toBe(deps);
    });

    it('rebuilds after resetDependencies', () => {
      process.env[EnvVar.INVOCATION_STORE_TABLE_NAME] = 'store';
      const first = getInvocationQueryDependencies();
      resetDependencies();
      expect(getInvocationQueryDependencies()).not.toBe(first);
    });

    it('throws InternalError naming the table variable when it is missing', () => {
      delete process.env[EnvVar.INVOCATION_STORE_TABLE_NAME];
      expect(() => getInvocationQueryDependencies()).toThrow(EnvVar.INVOCATION_STORE_TABLE_NAME);
    });
  });
});
