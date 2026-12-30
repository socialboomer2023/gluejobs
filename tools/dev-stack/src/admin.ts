/** `npm run admin:create`: the command line of the back office, with the settings of the development stack. In production: services/backoffice/src/cli.ts. */
import { askHidden, runAdminCli } from '@gp/backoffice';
import { command, currentStack } from './context';
import { fromNpm } from './npm-args';

command(async () => {
  const { envs, env } = currentStack();
  const argv = fromNpm(process.argv.slice(2), process.env);
  process.exitCode = await runAdminCli(argv, { ...envs.backoffice, ADMIN_BOOTSTRAP_PASSWORD: env.ADMIN_BOOTSTRAP_PASSWORD }, { print: (line) => console.log(line), askHidden });
});
