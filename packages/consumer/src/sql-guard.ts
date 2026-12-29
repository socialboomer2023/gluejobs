import { NonRetryableError } from './errors';

/** Thrown by `Tx.query`. Not retryable: the same handler would send the same statement again. */
export class TransactionControlError extends NonRetryableError {
  override name = 'TransactionControlError';
  constructor(statement: string) {
    super(`a handler must not control its transaction (${statement}): throw an error to undo it`);
  }
}

const ALONE = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE']);
const WORD = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y;

/** The control statement that the first words of a statement make, if any. */
function controlOf(words: string[]): string | undefined {
  const [first, ...rest] = words;
  if (first === undefined) return undefined;
  if (ALONE.has(first)) return first;
  if ((first === 'START' || first === 'PREPARE') && rest[0] === 'TRANSACTION') return `${first} TRANSACTION`;
  if (first === 'SET') {
    const what = rest[0] === 'LOCAL' || rest[0] === 'SESSION' ? rest[1] : rest[0];
    if (what === 'TRANSACTION' || what === 'CHARACTERISTICS') return 'SET TRANSACTION';
  }
  return undefined;
}

/**
 * The first statement in `sql` that would end, nest or change the surrounding transaction, or undefined. Follows Postgres'
 * lexical rules for comments, strings, quoted names and dollar quotes, so that neither hides a statement nor is taken for one.
 * SAVEPOINT is refused too: an error rolled back to a savepoint would look like a swallowed one. (COMMIT inside a DO block or a
 * procedure needs no check: Postgres refuses it within a transaction.)
 */
export function transactionControlIn(sql: string): string | undefined {
  let words: string[] = [];
  /** Whether only words, white space and comments have been seen since the statement began. */
  let leading = true;
  let i = 0;
  const match = (re: RegExp): string | undefined => { re.lastIndex = i; return re.exec(sql)?.[0]; };
  /** Moves past the end of a quoted part. A doubled quote needs no care: it ends one part and starts the next. */
  const skipTo = (end: string, from: number): void => { const at = sql.indexOf(end, from); i = at < 0 ? sql.length : at + end.length; };

  while (i < sql.length) {
    const ch = sql[i]!;
    if (/\s|\ufeff/.test(ch)) { i++; continue; }
    if (sql.startsWith('--', i)) { while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i++; continue; }
    if (sql.startsWith('/*', i)) {
      let depth = 1;
      for (i += 2; i < sql.length && depth > 0;) {
        if (sql.startsWith('/*', i)) { depth++; i += 2; } else if (sql.startsWith('*/', i)) { depth--; i += 2; } else i++;
      }
      continue;
    }
    if (ch === ';') {
      const control = controlOf(words);
      if (control) return control;
      words = [];
      leading = true;
      i++;
      continue;
    }
    const word = match(WORD);
    if (word) {
      i += word.length;
      if (word.length === 1 && /e/i.test(word) && sql[i] === "'") { // E'...': a backslash hides the next character
        for (i++; i < sql.length && sql[i] !== "'"; i++) if (sql[i] === '\\') i++;
        i++;
        // A doubled quote goes on with the same string, in which backslashes still count.
        while (sql[i] === "'") { for (i++; i < sql.length && sql[i] !== "'"; i++) if (sql[i] === '\\') i++; i++; }
        leading = false;
      } else if (leading && words.length < 3) words.push(word.toUpperCase());
      continue;
    }
    leading = false;
    const tag = ch === '$' ? match(DOLLAR_TAG) : undefined;
    if (tag) skipTo(tag, i + tag.length);
    else if (ch === "'" || ch === '"') skipTo(ch, i + 1);
    else i++;
  }
  return controlOf(words);
}
