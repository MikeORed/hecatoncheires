import { defineConfig } from 'vitest/config';
/**
 * Live tier configuration. Opt-in only: run through `HECATON_LIVE=1 pnpm test:live`.
 * Never part of `pnpm test` and never run by CI. Steps run sequentially because they share
 * one deployed stage.
 */
export default defineConfig({
  test: {
    include: ['test/live/**/*.live.test.ts'],
    testTimeout: 600000,
    hookTimeout: 1800000,
    fileParallelism: false,
    sequence: { concurrent: false },
    pool: 'forks',
    maxWorkers: 1,
    disableConsoleIntercept: true,
    globalSetup: ['test/live/global-setup.ts'],
  },
});
