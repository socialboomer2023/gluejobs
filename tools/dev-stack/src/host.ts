/** All services in one process, over a broker in its memory. Started by stack.ts, which sends the settings as the first message. */
import { InMemoryBroker, errorText } from '@gp/broker';
import { onShutdown, type EnvSource } from '@gp/service-kit';
import { publishAgain } from './databases';
import { startAll } from './services';
import type { AppService } from './settings';

if (!process.send) throw new Error('start it with `npm run dev:stack`');
const [envs] = await new Promise<[Record<AppService, EnvSource>]>((ok) => process.once('message', (m) => ok([m as Record<AppService, EnvSource>])));
try {
  for (const e of Object.values(envs)) await publishAgain(e.DATABASE_URL!);
  const broker = new InMemoryBroker();
  const { running, stop } = await startAll(envs, broker, { migrate: true });
  onShutdown(async () => { await stop(); await broker.close(); }, { error: (o: object) => console.error(JSON.stringify({ level: 50, service: 'host', ...o })) } as never);
  process.send({ ready: running.map((r) => r.name) });
} catch (e) {
  console.error(JSON.stringify({ level: 60, service: 'host', msg: errorText(e) }));
  process.exit(1);
}
