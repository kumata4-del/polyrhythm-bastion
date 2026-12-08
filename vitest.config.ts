import { defineConfig } from 'vitest/config';

// The tests cover the pure rule layer only (no DOM, no WebGL, no AudioContext).
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    // Property tests are short by default; a soak (FC_RUNS=40000) may take minutes.
    testTimeout: 300_000,
  },
});
