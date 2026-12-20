import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.{test,spec}.{ts,mts}', 'scripts/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
  },
});
