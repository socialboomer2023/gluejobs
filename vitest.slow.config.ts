import { defineConfig } from 'vitest/config';

/** Long statistical runs (`*.slow.test.ts`), started by hand with `npm run test:slow`. */
export default defineConfig({
  test: { include: ['{packages,services}/*/{src,test}/**/*.slow.test.ts'] },
});
