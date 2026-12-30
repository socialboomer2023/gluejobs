import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{packages,services,tools}/*/{src,test}/**/*.test.ts'],
    exclude: [...configDefaults.exclude, '**/*.slow.test.ts', '**/*.kafka.test.ts'], // see vitest.slow.config.ts, vitest.kafka.config.ts
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
