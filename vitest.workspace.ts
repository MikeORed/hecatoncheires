import { defineConfig } from 'vitest/config';

/**
 * Vitest workspace configuration for the Hecatoncheires monorepo.
 * Each package runs as its own project so its include/exclude/setupFiles apply
 * (for example, packages/cdk/test/setup.ts mocks NodejsFunction to skip esbuild):
 * - @hecaton/core (packages/core)
 * - @hecaton/api (packages/api)
 * - @hecaton/cdk (packages/cdk)
 * - @hecaton/examples (packages/examples, the agent tests under agents/)
 * - @hecaton/web (packages/web, no config file of its own)
 *
 * Project entries do not inherit root `test` options, so the shared timeout is
 * repeated on each project.
 *
 * HECATON_TEST_ENV (opt-in): set to `small` on a CPU-constrained machine where
 * CPU-heavy CDK tests time out under parallel load. It caps vitest at 2 workers
 * and gives the CDK project testTimeout 120000 and hookTimeout 60000. Core, api
 * and web keep 30 s. Unset (or any unrecognised value, which logs a warning)
 * leaves the default behaviour. PowerShell: $env:HECATON_TEST_ENV='small'; pnpm test
 */
const ALLOWED_TEST_ENVS = ['small'] as const;
const requestedEnv = process.env.HECATON_TEST_ENV;
const isSmall = requestedEnv === 'small';

if (requestedEnv !== undefined && requestedEnv !== '' && !isSmall) {
  console.warn(
    `[vitest.workspace] Unrecognised HECATON_TEST_ENV="${requestedEnv}". ` +
      `Allowed values: ${ALLOWED_TEST_ENVS.join(', ')}. Falling back to the default config.`,
  );
}

const shared = { testTimeout: 30000, passWithNoTests: true };
const cdkShared = isSmall ? { ...shared, testTimeout: 120000, hookTimeout: 60000 } : shared;

export default defineConfig({
  test: {
    ...shared,
    ...(isSmall ? { maxWorkers: 2 } : {}),
    projects: [
      {
        extends: './packages/core/vitest.config.ts',
        test: { ...shared, name: 'core', root: './packages/core' },
      },
      {
        extends: './packages/api/vitest.config.ts',
        test: { ...shared, name: 'api', root: './packages/api' },
      },
      {
        extends: './packages/cdk/vitest.config.ts',
        test: { ...cdkShared, name: 'cdk', root: './packages/cdk' },
      },
      {
        extends: './packages/examples/vitest.config.ts',
        test: { ...shared, name: 'examples', root: './packages/examples' },
      },
      {
        extends: './packages/web/vitest.config.ts',
        test: { ...shared, name: 'web', root: './packages/web' },
      },
      {
        test: {
          ...shared,
          name: 'contract',
          root: '.',
          environment: 'node',
          include: ['test/contract/**/*.test.ts'],
        },
      },
    ],
  },
});
