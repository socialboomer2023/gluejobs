import type { PoolClient } from '@gp/db';
import type { Json, JsonObject } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import type { Queryable } from '@gp/outbox';

export interface RoundEvent {
  seq: number;
  type: string;
  data: JsonObject;
  at: Date;
  prevHash: string;
  hash: string;
}

const GENESIS = '0'.repeat(64);

/** Covers everything an event says, its place in the chain and the round it belongs to. */
const hashOf = (roundId: string, e: Omit<RoundEvent, 'hash'>): string => fingerprint({ roundId, seq: e.seq, type: e.type, data: e.data, at: e.at.toISOString(), prevHash: e.prevHash });

const noBigint = (v: unknown): void => {
  if (typeof v === 'bigint') throw new TypeError('amounts in events are strings');
  if (typeof v === 'object' && v !== null) Object.values(v).forEach(noBigint);
};

/**
 * Appends to the history of a round, in the transaction of the change that it records. Takes the row lock of the round, which
 * orders the events; callers normally hold it already.
 */
export async function appendRoundEvent(c: PoolClient, roundId: string, type: string, data: { [key: string]: Json }, at: Date): Promise<void> {
  noBigint(data);
  const { rows: [head] } = await c.query('select events_count, events_hash from rounds where round_id = $1 for update', [roundId]);
  if (!head) throw new Error(`unknown round ${roundId}`);
  const event = { seq: head.events_count + 1, type, data, at, prevHash: head.events_hash as string };
  const hash = hashOf(roundId, event);
  await c.query('insert into round_events (round_id, seq, type, data, at, prev_hash, hash) values ($1,$2,$3,$4::jsonb,$5,$6,$7)', [roundId, event.seq, type, JSON.stringify(data), at, event.prevHash, hash]);
  await c.query('update rounds set events_count = $2, events_hash = $3 where round_id = $1', [roundId, event.seq, hash]);
}

export async function readRoundEvents(db: Queryable, roundId: string): Promise<RoundEvent[]> {
  const { rows } = await db.query('select seq, type, data, at, prev_hash, hash from round_events where round_id = $1 order by seq', [roundId]);
  return rows.map((r) => ({ seq: r.seq, type: r.type, data: r.data, at: r.at, prevHash: r.prev_hash, hash: r.hash }));
}

/** What is wrong with the history of a round, given where its chain should end. Empty: nothing. */
export function verifyChain(roundId: string, events: readonly RoundEvent[], head: { count: number; hash: string }): string[] {
  const problems: string[] = [];
  let prev = GENESIS;
  events.forEach((e, i) => {
    if (e.seq !== i + 1) problems.push(`event ${e.seq} is where event ${i + 1} should be`);
    if (e.prevHash !== prev) problems.push(`event ${e.seq} does not follow the one before it`);
    if (hashOf(roundId, e) !== e.hash) problems.push(`event ${e.seq} does not match its hash`);
    prev = e.hash;
  });
  if (events.length !== head.count || prev !== head.hash) problems.push('the chain does not end where it should');
  return problems;
}
