import { describe, expect, it } from 'vitest';
import { transientDbCause } from './errors';

const coded = (code: string) => Object.assign(new Error('x'), { code });

/** Written out rather than taken from the code: a code that is added or dropped there must be a decision here too. */
const TRANSIENT: Record<string, string[]> = {
  'connection exceptions (class 08)': ['08000', '08001', '08003', '08004', '08006', '08007', '08P01'],
  'insufficient resources (class 53)': ['53000', '53100', '53200', '53300', '53400'],
  'shutdown, crash, start, idle session': ['57P01', '57P02', '57P03', '57P05'],
  'standby, idle in transaction': ['25006', '25P03'],
  contention: ['40001', '40P01', '55P03', '57014'],
  'Node, connection': ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED'],
  'Node, local resources and network': ['EADDRNOTAVAIL', 'EMFILE', 'ENFILE', 'ENETDOWN', 'EHOSTDOWN', 'ENETRESET'],
};
const PERMANENT = [
  '00000', '02000', '0A000', '22001', '22003', '22021', '22P02', '22P05', '23502', '23503', '23505', '23514', '25000', '25001', '25P01', '25P02', '28000', '28P01', '2D000',
  '3D000', '40000', '40002', '40003', '42501', '42601', '42P01', '42P07', '54000', '54001', '55000', '55006', '57000', '57P04', '58000', '58030', 'P0001', 'XX000', 'XX001',
  'ENOENT', 'EACCES', 'ERR_TLS_CERT_ALTNAME_INVALID', '08', '080061', '5300', 'x08006', '',
];

describe('transientDbCause', () => {
  it.each(Object.entries(TRANSIENT).flatMap(([group, codes]) => codes.map((code) => [code, group])))('%s is transient (%s)', (code) => {
    expect(transientDbCause(coded(code))).toBe(code);
  });

  it.each(PERMANENT)('"%s" is not: a retry cannot cure it', (code) => {
    expect(transientDbCause(coded(code))).toBeUndefined();
  });

  it('recognises what pg reports without a code', () => {
    const messages: [string, string][] = [
      ['timeout exceeded when trying to connect', 'CONNECT_TIMEOUT'], ['timeout expired', 'CONNECT_TIMEOUT'], ['Connection terminated due to connection timeout', 'CONNECT_TIMEOUT'],
      ['Connection terminated', 'CONNECTION_LOST'], ['Connection terminated unexpectedly', 'CONNECTION_LOST'],
      ['Client has encountered a connection error and is not queryable', 'CONNECTION_LOST'], ['Client was closed and is not queryable', 'CONNECTION_LOST'],
      ['Query read timeout', 'QUERY_TIMEOUT'],
    ];
    for (const [message, cause] of messages) expect(transientDbCause(new Error(message)), message).toBe(cause);
  });

  it('is not fooled by similar messages, by a message with a permanent code, or by things that are not errors', () => {
    for (const message of ['boom', '', 'my timeout expired', 'timeout expired early', 'the Connection terminated', 'Query read timeout!', 'a Query read timeout', 'the file was closed', 'Cannot use a pool after calling end on the pool', 'ETIMEDOUT', '40001']) {
      expect(transientDbCause(new Error(message)), message).toBeUndefined();
    }
    expect(transientDbCause(Object.assign(new Error('Connection terminated'), { code: '23505' }))).toBeUndefined();
    expect(transientDbCause(Object.assign(new Error('Connection terminated'), { code: 7 }))).toBe('CONNECTION_LOST');
    for (const e of ['ECONNREFUSED', null, undefined, 40001, { code: '40001' }, { message: 'Connection terminated' }]) expect(transientDbCause(e)).toBeUndefined();
  });
});
