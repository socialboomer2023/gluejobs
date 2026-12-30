/** The web pages, started by stack.ts. A script of ours and not the command of Vite, so that it ends with the stack: on a message, and also when the stack was killed or its window closed. */
import { join } from 'node:path';
import { errorText } from '@gp/broker';
import { onShutdown } from '@gp/service-kit';
import { createServer } from 'vite';
import { ROOT } from './local-env';

try {
  const server = await createServer({ configFile: join(ROOT, 'apps/web/vite.config.ts'), clearScreen: false });
  await server.listen();
  server.printUrls();
  // It can wait for connections of browsers without end, and there is nothing to lose here.
  onShutdown(() => Promise.race([server.close(), new Promise((ok) => setTimeout(ok, 1_000))]), { error: (o: object) => console.error(JSON.stringify({ level: 50, service: 'web', ...o })) } as never);
  process.send?.('ready');
} catch (e) {
  console.error(JSON.stringify({ level: 60, service: 'web', msg: errorText(e) }));
  process.exit(1);
}
