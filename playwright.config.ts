import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 4100);
const runId = (process.env.TEST_RUN_ID ?? `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`)
  .toLowerCase().replace(/[^a-z0-9]/g, '').slice(-10);
process.env.E2E_SCHEMA ??= `e2e_${runId}`;
process.env.E2E_PREFIX ??= `e${runId.slice(-5)}`;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60000,
  fullyParallel: true,
  globalTeardown: './e2e/global-teardown.ts',
  use: { baseURL: `http://localhost:${port}`, locale: 'zh-CN' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'node dist/server/main.js',
    url: `http://localhost:${port}/healthz`,
    reuseExistingServer: false,
    env: {
      PORT: String(port),
      DB_SCHEMA: process.env.E2E_SCHEMA,
      BOT_DELAY_MS: '200',
      POKER_NEXT_HAND_DELAY_MS: '3000',
      LOG_LEVEL: 'warn',
    },
  },
});
