import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:18081/vault/';
const target = new URL(baseURL);
const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];

// These tests store synthetic artifacts. Never point them at the deployed service.
if (!loopbackHosts.includes(target.hostname) || !['http:', 'https:'].includes(target.protocol)) {
  throw new Error('E2E_BASE_URL must be a loopback HTTP(S) URL for an isolated test backend.');
}
if (target.username || target.password) {
  throw new Error('Supply test credentials through E2E_USERNAME and E2E_PASSWORD, never in the URL.');
}

const username = process.env.E2E_USERNAME;
const password = process.env.E2E_PASSWORD;
if (Boolean(username) !== Boolean(password)) {
  throw new Error('Set both E2E_USERNAME and E2E_PASSWORD, or neither for an unprotected local backend.');
}

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  outputDir: 'test-results',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    actionTimeout: 20_000,
    httpCredentials: username && password ? { username, password, origin: target.origin } : undefined,
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
    // Network traces can retain authentication headers. Capture only deliberate UI screenshots.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});
