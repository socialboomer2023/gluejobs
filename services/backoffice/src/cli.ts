/** npx tsx services/backoffice/src/cli.ts create --username <name> --role superadmin. See docs/runbooks/backoffice-operations.md. */
import { askHidden, runAdminCli } from './admin-cli';

process.exitCode = await runAdminCli(process.argv.slice(2), process.env, { print: (line) => console.log(line), askHidden });
