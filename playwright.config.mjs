import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/browser', fullyParallel: false, workers: 1, timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:4321', headless: true, screenshot: 'only-on-failure' },
  webServer: { command: 'node test/fixtures/demo-server.mjs', url: 'http://127.0.0.1:4321/healthz', reuseExistingServer: false },
  outputDir: 'runs/browser-results',
});
