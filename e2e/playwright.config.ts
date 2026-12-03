import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  apiUrl,
  appOrigin,
  backendDir,
  backendEnv,
  backendPort,
  frontendDir,
  frontendPort,
  networkGuard,
} from './support/env.mjs';

const e2eDir = import.meta.dirname;
const quote = (value: string) => JSON.stringify(value);

// The suite drives the real application: a throwaway GraphQL backend on a fresh
// SQLite database with the demo seed, and the Vite dev server pointed at it.
// Playwright starts the backend before the tests, so scripts/prepare-db.mjs
// migrates and seeds first; nothing is stubbed inside the app.
export default defineConfig({
  testDir: './specs',
  outputDir: './.tmp/test-results',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // Fails the run if the backend ever reached for a third-party API.
  globalTeardown: './global-teardown.ts',
  // One worker: every spec shares the same backend and demo workspace, and the
  // sign-in rate limit is per address.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: appOrigin,
    // The demo seed writes UTC days; a fixed timezone keeps date ranges identical everywhere.
    timezoneId: 'UTC',
    locale: 'en-US',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: [
        'node',
        quote(path.join(e2eDir, 'scripts', 'prepare-db.mjs')),
        '&&',
        'node',
        '--import',
        quote(pathToFileURL(networkGuard).href),
        '--import',
        'tsx',
        'src/index.ts',
      ].join(' '),
      cwd: backendDir,
      env: backendEnv({ PORT: String(backendPort) }),
      url: apiUrl,
      // Migrating and demo-seeding a fresh database takes about a minute.
      timeout: 300_000,
      // Set E2E_REUSE_SERVER=1 to attach to servers you started yourself while debugging.
      reuseExistingServer: !process.env.CI && process.env.E2E_REUSE_SERVER === '1',
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: ['npx', 'vite', '--host', '127.0.0.1', '--port', String(frontendPort), '--strictPort'].join(' '),
      cwd: frontendDir,
      env: { ...process.env, VITE_GRAPHQL_URL: apiUrl },
      url: appOrigin,
      timeout: 120_000,
      reuseExistingServer: !process.env.CI && process.env.E2E_REUSE_SERVER === '1',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
