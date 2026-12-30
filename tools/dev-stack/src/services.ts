import { createServer, type AddressInfo } from 'node:net';
import type { Broker } from '@gp/broker';
import { backofficeProcess } from '@gp/backoffice';
import { cashierProcess } from '@gp/cashier';
import { gatewayProcess } from '@gp/gateway';
import { ledgerProcess } from '@gp/ledger';
import { playerProcess } from '@gp/player';
import { rgsProcess } from '@gp/rgs';
import { rngProcess } from '@gp/rng';
import { rulesProcess } from '@gp/rules';
import { startService, type EnvSource, type Running, type ServiceDefinition, type StartOptions } from '@gp/service-kit';
import { walletProcess } from '@gp/wallet';
import { DEFAULT_PORTS, type AppService, type Ports } from './settings';

/** In the order in which they start: each finds those it calls. */
export const DEFINITIONS: ServiceDefinition<any>[] = [ledgerProcess, playerProcess, rngProcess, rulesProcess, walletProcess, rgsProcess, cashierProcess, gatewayProcess, backofficeProcess];

/** All services in this process, each on its own port, over one broker. */
export async function startAll(envs: Record<AppService, EnvSource>, broker: Broker, o: Omit<StartOptions, 'broker'> = {}, definitions = DEFINITIONS): Promise<{ running: Running[]; stop(): Promise<void> }> {
  const running: Running[] = [];
  const stop = async () => { for (const s of [...running].reverse()) await s.stop(); };
  try {
    for (const d of definitions) running.push(await startService(d, envs[d.name as AppService], { ...o, broker }));
  } catch (e) {
    await stop();
    throw e;
  }
  return { running, stop };
}

/** Ports that are free now, for tests. All are held at the same time, so that none is given twice. */
export async function freePorts(): Promise<Ports> {
  const names = Object.keys(DEFAULT_PORTS) as (keyof Ports)[];
  const servers = await Promise.all(names.map(() => new Promise<ReturnType<typeof createServer>>((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => ok(s)); })));
  const ports = Object.fromEntries(names.map((n, i) => [n, (servers[i]!.address() as AddressInfo).port])) as Ports;
  await Promise.all(servers.map((s) => new Promise((ok) => s.close(ok))));
  return ports;
}
