import { defineConfig, devices } from '@playwright/test'

const apiPort = process.env.API_PORT || '3003'
const webPort = process.env.WEB_PORT || '5174'

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? 'github' : 'html',
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @ontology-search/api dev',
      url: `http://localhost:${apiPort}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      cwd: '../..',
      env: { ...process.env, API_PORT: apiPort },
    },
    {
      command: 'pnpm --filter @ontology-search/web dev',
      url: `http://localhost:${webPort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      cwd: '../..',
      env: { ...process.env, API_PORT: apiPort, WEB_PORT: webPort },
    },
  ],
})
