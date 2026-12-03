import { defineConfig, devices } from '@playwright/test';

const existingServer = process.env.ALPINE_TEST_URL;
const baseURL = existingServer ?? 'http://127.0.0.1:4173';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 90000,
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    viewport: { width: 900, height: 600 },
    launchOptions: {
      executablePath,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
    trace: 'retain-on-failure',
  },
  webServer: existingServer ? undefined : {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
