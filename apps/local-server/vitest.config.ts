import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    // Vitest 5 no longer skips dist/ by default; tsc emits compiled *.test.js there.
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'node',
    pool: 'forks',
    setupFiles: ['./src/test-setup.ts'],
    deps: {
      interopDefault: true,
    },
  },
});
