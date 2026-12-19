import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { SYNTH_SCENARIOS, synthesize, type SynthScenario } from './synth.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Output directory of each synthesized scenario, keyed by scenario name. */
    synthOutdirs: Record<SynthScenario, string>;
  }
}

/** Vitest globalSetup: synthesizes both scenarios once and provides their paths. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'hecaton-synth-'));
  const outdirs = {} as Record<SynthScenario, string>;

  const scenarios = Object.keys(SYNTH_SCENARIOS) as SynthScenario[];
  // Sequential: each run is short and parallel tsx processes only add noise.
  for (const name of scenarios) {
    const { stage, context } = SYNTH_SCENARIOS[name];
    const outdir = join(root, name);
    await synthesize({ stage, outdir, context });
    outdirs[name] = outdir;
  }

  project.provide('synthOutdirs', outdirs);

  return async () => {
    await rm(root, { recursive: true, force: true });
  };
}
