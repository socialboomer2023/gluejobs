import { z, type ZodRawShape } from 'zod';

/** Wrong configuration. Names the variables; never their values, which can be secrets. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** `development` and `test`, written exactly so, relax some checks. Everything else, a typo and nothing at all included, is production. */
export const isDevelopment = (nodeEnv: string | undefined): boolean => nodeEnv === 'development' || nodeEnv === 'test';

// ---- types of variables ----

export const text = (max = 1000) => z.string().min(1).max(max);
export const integer = (min: number, max: number) => z.string().regex(/^\d{1,15}$/, 'must be a whole number').transform(Number).pipe(z.number().min(min, `must be at least ${min}`).max(max, `must be at most ${max}`));
export const flag = () => z.enum(['true', 'false']).transform((v) => v === 'true');
export const list = () => z.string().transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean));
export const httpUrl = () => z.string().refine((v) => { try { return /^https?:$/.test(new URL(v).protocol) && !v.endsWith('/'); } catch { return false; } }, 'must be an http(s) URL without a trailing slash');
/** 32 random bytes as 64 hexadecimal digits. */
export const secretKey = () => z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 hexadecimal digits').transform((v) => Buffer.from(v, 'hex'));
export const json = <T extends z.ZodTypeAny>(schema: T) => z.string().transform((v, ctx): unknown => {
  try { return JSON.parse(v); } catch { ctx.addIssue({ code: 'custom', message: 'must be JSON' }); return z.NEVER; }
}).pipe(schema) as unknown as z.ZodType<z.infer<T>, z.ZodTypeDef, string>;

/** What every process has. */
export const COMMON_ENV = {
  NODE_ENV: z.string().default('production'),
  /** 127.0.0.1 unless said otherwise: nothing is reachable from other machines by accident. */
  HOST: text(100).default('127.0.0.1'),
  PORT: integer(0, 65_535),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
  DB_POOL_MAX: integer(1, 200).default('10'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  BROKER: z.enum(['kafka', 'memory']).default('kafka'),
  INTERNAL_AUTH: z.enum(['required', 'off']).default('required'),
  /** The Ed25519 key of this service, and the public keys of all, as JSON by name. Base64 of DER. */
  SERVICE_PRIVATE_KEY: text(500).optional(),
  SERVICE_PUBLIC_KEYS: json(z.record(z.string())).optional(),
  CLOSE_GRACE_MS: integer(0, 600_000).default('20000'),
} satisfies ZodRawShape;
export type CommonEnv = z.infer<z.ZodObject<typeof COMMON_ENV>>;

export type EnvSource = Readonly<Record<string, string | undefined>>;

/** Reads and checks variables. An empty one counts as absent. Reports every problem at once. */
export function readEnv<S extends ZodRawShape>(shape: S, env: EnvSource): z.infer<z.ZodObject<S>> {
  const given = Object.fromEntries(Object.keys(shape).map((k) => [k, env[k] === '' ? undefined : env[k]]));
  const parsed = z.object(shape).safeParse(given);
  if (parsed.success) return parsed.data;
  // The message of zod for a wrong literal quotes what it got.
  const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.code === 'invalid_enum_value' ? `must be one of ${i.options.join(', ')}` : i.code === 'invalid_type' && given[String(i.path[0])] === undefined ? 'is required' : i.code === 'custom' || i.code === 'invalid_string' || i.code === 'too_small' || i.code === 'too_big' ? i.message : 'is invalid'}`);
  throw new ConfigError(`invalid configuration: ${[...new Set(problems)].join('; ')}`);
}

/** Settings that only a developer's machine may have. */
export function checkCommon(e: CommonEnv): void {
  if (e.INTERNAL_AUTH === 'required' && (!e.SERVICE_PRIVATE_KEY || !e.SERVICE_PUBLIC_KEYS)) throw new ConfigError('invalid configuration: SERVICE_PRIVATE_KEY and SERVICE_PUBLIC_KEYS are required (INTERNAL_AUTH is required)');
  if (isDevelopment(e.NODE_ENV)) return;
  if (e.INTERNAL_AUTH === 'off') throw new ConfigError('invalid configuration: INTERNAL_AUTH: off is refused outside development');
  if (e.BROKER === 'memory') throw new ConfigError('invalid configuration: BROKER: memory is refused outside development');
}
