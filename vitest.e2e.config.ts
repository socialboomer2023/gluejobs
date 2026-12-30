import { defineConfig } from 'vitest/config';

/** In a real browser, opt-in: `npm run test:e2e`. The first time on a machine: `npx playwright install chromium`. */
export default defineConfig({
  test: { include: ['apps/*/e2e/**/*.e2e.ts'], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false },
});
