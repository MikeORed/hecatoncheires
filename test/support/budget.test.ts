import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LIVE_BUDGET_CEILING_USD,
  LOAD_PROFILE,
  LOAD_RECORD_CAP,
  LOAD_UNIT_PRICES,
  loadBound,
  MAX_ALARM_WAITS,
  MAX_RUN_INVOCATIONS,
  MODEL_PRICES,
  spendBound,
  MAX_HARNESS_INVOCATIONS,
  MAX_OUTPUT_TOKENS_PER_INVOCATION,
  MAX_SYNTHETIC_RECORDS,
  MAX_UNASSIGNED_PROFILE_ATTEMPTS,
} from '../live/budget.js';

import type { LoadStep } from './pipeline-load.js';
import { EXAMPLES_PACKAGE_DIR } from './synth.js';

describe('live budget constants', () => {
  it('keeps the close-out invocation count per live file small and fixed', () => {
    expect(MAX_HARNESS_INVOCATIONS).toBe(6);
  });

  it('allows one unassigned-profile attempt', () => {
    expect(MAX_UNASSIGNED_PROFILE_ATTEMPTS).toBe(1);
  });

  it('keeps the output token limit per invocation small and fixed', () => {
    expect(MAX_OUTPUT_TOKENS_PER_INVOCATION).toBe(64);
  });

  it('keeps the synthetic-record and alarm-wait caps unchanged', () => {
    expect(MAX_SYNTHETIC_RECORDS).toBe(60);
    expect(MAX_ALARM_WAITS).toBe(4);
  });
});

interface SeedFile {
  readonly agentType: string;
  readonly modelBindings: readonly { modelId: string }[];
  readonly runtimeConfig?: { maxOutputTokens?: number };
}

const seedsDir = join(EXAMPLES_PACKAGE_DIR, 'seeds');
const seeds = readdirSync(seedsDir)
  .filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(join(seedsDir, name), 'utf8')) as SeedFile);

describe('Spend_Bound and the Run_Invocation_Cap', () => {
  it('keeps the run cap at 16 and the ceiling at 3 US dollars', () => {
    expect(MAX_RUN_INVOCATIONS).toBe(16);
    expect(LIVE_BUDGET_CEILING_USD).toBe(3);
  });

  it('stays at or below the Live_Budget_Ceiling', () => {
    expect(spendBound()).toBeGreaterThan(0);
    expect(spendBound()).toBeLessThanOrEqual(LIVE_BUDGET_CEILING_USD);
  });

  it('has a price entry, with source and date, for every model of both Seeds', () => {
    const models = new Set(seeds.flatMap((s) => s.modelBindings.map((b) => b.modelId)));
    expect(models.size).toBeGreaterThanOrEqual(2);
    for (const model of models) {
      const price = MODEL_PRICES[model];
      expect(price, model).toBeDefined();
      expect(price?.inputPerMTok).toBeGreaterThan(0);
      expect(price?.outputPerMTok).toBeGreaterThan(0);
      expect(price?.source).toMatch(/^https:\/\//);
      expect(price?.dateRead).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('keeps the output token limit within the Runtime Seed maxOutputTokens', () => {
    const runtimeSeeds = seeds.filter((s) => s.agentType === 'agentcore-runtime');
    expect(runtimeSeeds.length).toBeGreaterThan(0);
    for (const seed of runtimeSeeds) {
      expect(MAX_OUTPUT_TOKENS_PER_INVOCATION).toBeLessThanOrEqual(
        seed.runtimeConfig?.maxOutputTokens ?? 0,
      );
    }
  });
});

describe('Load_Bound and the Load_Profile', () => {
  it('keeps the Spend_Bound plus the Load_Bound within the Live_Budget_Ceiling', () => {
    expect(loadBound()).toBeGreaterThan(0);
    expect(spendBound() + loadBound()).toBeLessThanOrEqual(LIVE_BUDGET_CEILING_USD);
  });

  it('has at least three steps with strictly increasing rates', () => {
    expect(LOAD_PROFILE.length).toBeGreaterThanOrEqual(3);
    LOAD_PROFILE.forEach((step, i) => {
      if (i > 0) {
        expect(step.ratePerSecond).toBeGreaterThan((LOAD_PROFILE[i - 1] as LoadStep).ratePerSecond);
      }
    });
  });

  it('plans no more records than the Load_Record_Cap', () => {
    const total = LOAD_PROFILE.reduce((s, x) => s + x.ratePerSecond * x.durationSeconds, 0);
    expect(total).toBeLessThanOrEqual(LOAD_RECORD_CAP);
  });

  it('has a source and a date for every unit price', () => {
    for (const [name, price] of Object.entries(LOAD_UNIT_PRICES)) {
      expect(price.source, name).toMatch(/^https:\/\//);
      expect(price.dateRead, name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(price.perUnit, name).toBeGreaterThan(0);
      expect(price.unitsPerRecord, name).toBeGreaterThan(0);
      expect(['aws-page', 'unverified-conservative'], name).toContain(price.provenance);
    }
  });
});
