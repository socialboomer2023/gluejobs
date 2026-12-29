import { defineConfig } from 'vitest/config';

/**
 * Tests against a real broker, started by hand with `KAFKA_BROKERS=localhost:9092 npm run test:kafka`; skipped without it.
 * One file at a time: some of them kill the broker.
 */
export default defineConfig({
  test: {
    include: ['{packages,services}/*/{src,test}/**/*.kafka.test.ts'],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
