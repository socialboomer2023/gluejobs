import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE_FILE = /\.(?:[cm]?[jt]s|tsx)$/;

/**
 * Uses of the non-cryptographic generator: as a property (`.`, `?.` or an index with a literal), of the bare or the global
 * object, and destructured. Cryptographic sources (`randomBytes`, `getRandomValues`) are fine. A text scan cannot see
 * everything: an alias of the whole object, or a computed property name, gets through and is left to code review.
 */
const BANNED = [
  /\bMath(?:['"`]\s*\])?\s*\??\.\s*random\b/,
  /\bMath(?:['"`]\s*\])?\s*(?:\?\.)?\s*\[\s*(['"`])random\1\s*\]/,
  /\{[^{}]*\brandom\b[^{}]*\}\s*=\s*(?:\w+\s*\.\s*)?Math\b/,
];

/** All source files below `dir`, without node_modules and dot-directories. Symbolic links are not followed. */
export function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) return sourceFiles(path);
    return stat.isFile() && SOURCE_FILE.test(name) ? [path] : [];
  });
}

export function findMathRandom(files: string[]): string[] {
  return files.filter((file) => {
    const text = readFileSync(file, 'utf8');
    return BANNED.some((pattern) => pattern.test(text));
  });
}
