import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests', workers: 1, expect: { timeout: 30000 }, reporter: 'list', retries: 0, timeout: 120000,
  use: { trace: 'off', screenshot: 'off', video: 'off', baseURL: 'http://127.0.0.1:18081/vault/' } });
