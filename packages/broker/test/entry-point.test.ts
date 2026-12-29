import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as index from '@gp/broker';
import * as testing from '@gp/broker/testing';

const HOOKS = ['publishRaw', 'crash', 'loseNextAck', 'setAvailable', 'messages'];
const root = fileURLToPath(new URL('../../../', import.meta.url));

describe('test hooks stay out of production code', () => {
  it('the package index exports neither the testing entry point nor a class with a hook', async () => {
    for (const name of Object.keys(testing)) expect(index, name).not.toHaveProperty(name);
    const broker = new index.InMemoryBroker();
    const kafka = new index.KafkaBroker({ brokers: ['localhost:1'], clientId: 'x' });
    await broker.createTopics([{ topic: 't' }]);
    const subscription = await broker.subscribe({ group: 'g', topics: ['t'], handler: async () => undefined });
    for (const hook of HOOKS) for (const o of [broker, kafka, subscription]) expect(hook in o, hook).toBe(false);
    await broker.close();
    await kafka.close();
  });

  it('the production Kafka client ignores a socketFactory', () => {
    class Probe extends index.KafkaBroker { config() { return this.clientConfig(); } }
    const socketFactory = () => { throw new Error('not reached'); };
    expect(new Probe({ brokers: ['localhost:1'], clientId: 'x', socketFactory } as never).config()).not.toHaveProperty('socketFactory');
  });

  it('files inside the package cannot be imported past its entry points', () => {
    const { exports } = JSON.parse(readFileSync(join(root, 'packages/broker/package.json'), 'utf8'));
    expect(Object.keys(exports).sort()).toEqual(['.', './testing', './testing/kafka-env']);
  });

  it('no production source imports a testing entry point', () => {
    const offenders: string[] = [];
    for (const group of ['packages', 'services']) {
      for (const name of readdirSync(join(root, group))) {
        for (const dir of ['src', 'scripts']) {
          let files: string[];
          try { files = readdirSync(join(root, group, name, dir), { recursive: true, encoding: 'utf8' }); } catch { continue; }
          for (const f of files) {
            if (!f.endsWith('.ts') || f.endsWith('.test.ts') || /(^|\/)(testing|testkit)\.ts$/.test(f)) continue;
            const text = readFileSync(join(root, group, name, dir, f), 'utf8');
            if (/'@gp\/(broker|db\/src)\/testing/.test(text) || (name === 'broker' && /'\.\/testing'/.test(text))) offenders.push(join(name, dir, f));
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
