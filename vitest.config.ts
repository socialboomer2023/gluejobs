import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['{packages,services,tools,apps}/*/{src,test}/**/*.test.{ts,tsx}'],
    exclude: [...configDefaults.exclude, '**/*.slow.test.ts', '**/*.kafka.test.ts'], // see vitest.slow.config.ts, vitest.kafka.config.ts
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
