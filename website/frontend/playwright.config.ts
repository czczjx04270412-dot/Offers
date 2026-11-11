import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  outputDir: '../.local-preview/e2e-results',
  use: {
    baseURL: 'http://127.0.0.1:5197',
    viewport: { width: 1440, height: 1050 },
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --port 5197 --strictPort',
    url: 'http://127.0.0.1:5197',
    env: { VITE_RESUME_OPTIMIZATION_ENDPOINT: '/api/resume/optimize' },
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
