import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/integration/**/*.test.ts'], environment: 'node', env: { LOG_LEVEL: 'warn' }, testTimeout: 30000, hookTimeout: 60000 },
});
