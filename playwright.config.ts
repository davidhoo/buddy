import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  use: {
    baseURL: process.env.BUDDY_E2E_BASE_URL ?? 'http://localhost:5173',
    locale: 'zh-CN',
    ...(process.env.BUDDY_E2E_CHANNEL ? { channel: process.env.BUDDY_E2E_CHANNEL } : {})
  }
})
