import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/browser/**/*.browser.js'],
    fileParallelism: false,
    hookTimeout: 30000,
    testTimeout: 15000,
  },
});
