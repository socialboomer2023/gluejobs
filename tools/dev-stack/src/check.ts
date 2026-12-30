/**
 * `npm run dev:check`: what somebody does on the first day, without anybody at the keyboard. Starts the stack with demo data, opens the
 * pages, runs the smoke test, stops, starts again on the same databases, runs it again. For CI; needs a fresh installation.
 */
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { command } from './context';
import { ENV_FILE, ROOT, loadLocalEnv, portsFrom } from './local-env';

const script = (name: string) => join(ROOT, 'tools/dev-stack/src', name);
const options = { cwd: ROOT, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] as ('ignore' | 'inherit' | 'ipc')[] };

async function start(args: string[]): Promise<ChildProcess> {
  const child = fork(script('stack.ts'), args, options);
  const outcome = await Promise.race([once(child, 'message').then(() => 'ready'), once(child, 'exit').then(([code]) => `ended with code ${code}`)]);
  if (outcome !== 'ready') throw new Error(`the stack ${outcome}`);
  return child;
}
/** As Ctrl+C does it, but by a message, which also works where there is no console. */
async function stop(child: ChildProcess): Promise<void> {
  const ended = once(child, 'exit');
  child.send('shutdown');
  const [code] = await ended;
  if (code !== 0) throw new Error(`the stack stopped with code ${code}`);
}
async function run(name: string): Promise<void> {
  const [code] = await once(spawn(process.execPath, ['--import', 'tsx', script(name)], { cwd: ROOT, stdio: 'inherit' }), 'exit');
  if (code !== 0) throw new Error(`${name} failed`);
}

command(async () => {
  const web = `http://localhost:${portsFrom(loadLocalEnv().env).web}`;
  for (const [n, args] of [['first', ['seed']], ['second', []]] as [string, string[]][]) {
    console.log(`\n==== ${n} start ====`);
    const child = await start(args);
    try {
      for (const [path, title] of [['/', 'Roulette (demo)'], ['/admin/', 'Admin console'], ['/admin', 'Admin console'], ['/src/player/main.tsx', 'createRoot'], ['/api/v1/config', 'exclusionDays']] as const) {
        const page = await fetch(web + path).then((r) => r.text());
        if (!page.includes(title)) throw new Error(`${web}${path} does not show "${title}"`);
      }
      for (const file of [ENV_FILE, '.dev', 'package.json']) {
        const { status } = await fetch(`${web}/@fs/${join(ROOT, file).replaceAll('\\', '/').replace(/^\//, '')}?raw`);
        if (status !== 403 && status !== 404) throw new Error(`the web server hands out ${file} (${status})`);
      }
      await run('smoke.ts');
    } finally { await stop(child); }
  }
  console.log('\nThe development stack works on this machine.');
});
