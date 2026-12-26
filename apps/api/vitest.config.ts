import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['./tests/setup/global-setup.ts'],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 25_000,
    hookTimeout: 25_000,
    restoreMocks: true,
    clearMocks: true,
  },
});
