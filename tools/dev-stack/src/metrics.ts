/** `npm run dev:metrics`: the metrics of all services of the running stack, read as the identity `monitor`. */
import { createServiceIdentity } from '@gp/http-kit';
import { command, currentStack } from './context';
import { APP_SERVICES, serviceKey } from './settings';

command(async () => {
  const { secrets, ports } = currentStack();
  const me = createServiceIdentity('monitor', serviceKey(secrets, 'monitor'));
  for (const s of APP_SERVICES) {
    const port = s === 'gateway' ? ports.gatewayInternal : s === 'backoffice' ? ports.backofficeInternal : ports[s];
    const r = await fetch(`http://127.0.0.1:${port}/metrics`, { headers: me.headersFor(s)() });
    console.log(`\n##### ${s} (${r.status}) #####\n${await r.text()}`);
  }
});
