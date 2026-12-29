import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{packages,services}/*/{src,test}/**/*.test.ts'],
    exclude: [...configDefaults.exclude, '**/*.slow.test.ts'], // see vitest.slow.config.ts
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
