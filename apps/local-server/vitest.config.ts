import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    pool: 'forks',
    setupFiles: ['./src/test-setup.ts'],
    deps: {
      interopDefault: true,
    },
  },
});
