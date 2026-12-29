import { createHash } from 'node:crypto';

/**
 * Deterministic JSON: sorted keys, bigint tagged so it never collides with number or string.
 * Only plain data is supported. Unsupported values (non-finite numbers, undefined, functions,
 * symbols, class instances such as Date/Map/Set, cyclic structures, and the reserved "$bigint"
 * key) throw a TypeError instead of silently colliding with other payloads.
 */
export function canonicalJson(value: unknown, seen: object[] = []): string {
  switch (typeof value) {
    case 'bigint':
      return `{"$bigint":"${value.toString()}"}`;
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`cannot fingerprint a non-finite number: ${value}`);
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new TypeError(`cannot fingerprint a value of type ${typeof value}`);
  }
  if (value === null) return 'null';
  const obj = value as object;
  if (seen.includes(obj)) throw new TypeError('cannot fingerprint a cyclic structure');
  const next = [...seen, obj];
  if (Array.isArray(obj)) return `[${Array.from(obj, (v) => canonicalJson(v, next)).join(',')}]`;
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`cannot fingerprint a ${proto?.constructor?.name ?? 'non-plain'} object; convert it to plain data first`);
  }
  const rec = obj as Record<string, unknown>;
  if ('$bigint' in rec) throw new TypeError('"$bigint" is a reserved key');
  const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k], next)}`).join(',')}}`;
}

/** SHA-256 over canonical JSON; used to detect an idempotency key being reused with a different payload. */
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
