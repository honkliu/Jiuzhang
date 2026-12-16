import { defineConfig, devices } from '@playwright/test';

/**
 * E2E tests run against a running KanKan stack:
 *   server: `dotnet run` (http://localhost:5001)
 *   client: `npx vite --port 5173`
 * Override the client URL with KANKAN_E2E_URL.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.KANKAN_E2E_URL || 'http://localhost:5173',
    viewport: { width: 1400, height: 900 },
    permissions: ['camera', 'microphone'],
    trace: 'retain-on-failure',
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } } }],
});
