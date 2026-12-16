import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // Test files share ody_test and reset it in beforeEach, so they must not overlap.
    fileParallelism: false,
  },
});
