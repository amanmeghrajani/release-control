import { defineConfig } from '@playwright/test'
const baseURL = 'http://127.0.0.1:4415'
// Allow space for the fourth audit row and cache timer without resizing the recording.
const viewport = { width: 1440, height: process.env.RECORD ? 1200 : 1090 }
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL,
    viewport,
    channel: process.env.CHANNEL,
    video: process.env.RECORD ? { mode: 'on', size: viewport } : 'off',
  },
  webServer: {
    url: baseURL,
    command: 'CONTROL_DB=:memory: PORT=4415 npm start',
    timeout: 90000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
