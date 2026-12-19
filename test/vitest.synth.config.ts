import { defineConfig } from 'vitest/config';

/**
 * Synth tier configuration. The globalSetup synthesizes the CDK app once per scenario
 * and provides the output directories to tests through `inject('synthOutdirs')`.
 */
export default defineConfig({
  test: {
    include: ['test/synth/**/*.test.ts', 'test/support/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 30000,
    hookTimeout: 180000,
    globalSetup: ['test/support/global-synth.ts'],
  },
});
