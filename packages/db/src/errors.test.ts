import { describe, expect, it } from 'vitest';
import { transientDbCause } from './errors';

const coded = (code: string) => Object.assign(new Error('x'), { code });

describe('transientDbCause', () => {
  it('recognises outages, contention and lost connections', () => {
    for (const c of ['40001', '40P01', '55P03', '57014', '57P01', '25P03', '08006', '53300', 'ECONNREFUSED', 'EPIPE']) expect(transientDbCause(coded(c)), c).toBe(c);
    expect(transientDbCause(new Error('timeout exceeded when trying to connect'))).toBe('CONNECT_TIMEOUT');
    expect(transientDbCause(new Error('Connection terminated unexpectedly'))).toBe('CONNECTION_LOST');
    expect(transientDbCause(new Error('Client has encountered a connection error and is not queryable'))).toBe('CONNECTION_LOST');
    expect(transientDbCause(new Error('Query read timeout'))).toBe('QUERY_TIMEOUT');
  });

  it('does not call a fault of the statement or the data transient', () => {
    for (const c of ['23505', '23514', '22003', '22P05', '42P01', '25P02', '42501']) expect(transientDbCause(coded(c)), c).toBeUndefined();
    for (const e of [new Error('boom'), 'ECONNREFUSED', null, undefined, { code: '40001' }]) expect(transientDbCause(e)).toBeUndefined();
  });
});
