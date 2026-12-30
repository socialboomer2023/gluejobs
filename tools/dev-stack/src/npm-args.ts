/**
 * PowerShell drops the `--` of `npm run admin:create -- --username bob --role superadmin`. npm then takes the options for its own: it
 * passes on only their values, in order, and leaves `npm_config_username=true` in the environment. This puts them together again:
 * the first value is the user name, the others are roles.
 */
export function fromNpm(argv: string[], env: Record<string, string | undefined>): string[] {
  const swallowed = env.npm_config_username !== undefined && argv.length > 1 && !argv.some((a) => a.startsWith('--'));
  if (!swallowed) return argv;
  const [command, username, ...roles] = argv;
  return [command!, '--username', username!, ...roles.flatMap((r) => ['--role', r]), ...(env.npm_config_totp === undefined ? [] : ['--totp']), ...(env.npm_config_must_change_password === undefined ? [] : ['--must-change-password'])];
}
