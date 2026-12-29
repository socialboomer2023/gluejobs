import { describe, expect, it } from 'vitest';
import { transactionControlIn } from './sql-guard';

describe('transactionControlIn', () => {
  it('finds every statement that would end or change the transaction, however it is written', () => {
    const cases: [string, string][] = [
      ...['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE'].flatMap((k): [string, string][] => [[k, k], [k.toLowerCase(), k], [`${k} x`, k], [`\n\t ${k};`, k]]),
      ['START TRANSACTION', 'START TRANSACTION'], ['start /* */ transaction read only', 'START TRANSACTION'], ['prepare transaction \'x\'', 'PREPARE TRANSACTION'],
      ['SET TRANSACTION ISOLATION LEVEL SERIALIZABLE', 'SET TRANSACTION'], ['set local transaction read only', 'SET TRANSACTION'], ['set session characteristics as transaction read only', 'SET TRANSACTION'],
      ['rollback to savepoint a', 'ROLLBACK'], [' /*x*/ ROLLBACK', 'ROLLBACK'], ['/* a /* nested */ b */rollback', 'ROLLBACK'], ['-- note\nrollback', 'ROLLBACK'], ['-- note\rrollback', 'ROLLBACK'],
      ['select 1; ROLLBACK', 'ROLLBACK'], [';;rollback', 'ROLLBACK'], ['ROLLBACK; INSERT INTO t VALUES (1)', 'ROLLBACK'], ['\u00a0\ufeffrollback', 'ROLLBACK'],
      ["select 'a;b'; commit", 'COMMIT'], ["select 'it''s'; commit", 'COMMIT'], ["select 'a\\'; commit", 'COMMIT'], ["select E'a\\'; x'; commit", 'COMMIT'], ["select e'\\\\'; commit", 'COMMIT'],
      ['select $$ ; $$; commit', 'COMMIT'], ['select $a$ $$ ; $a$; commit', 'COMMIT'], ['select "a;""b"; commit', 'COMMIT'], ['select $1; commit', 'COMMIT'], ['select a$b$; commit', 'COMMIT'], ['select 1 -- x;\n; commit', 'COMMIT'],
    ];
    for (const [sql, keyword] of cases) expect(transactionControlIn(sql), JSON.stringify(sql)).toBe(keyword);
  });

  it('leaves everything else alone', () => {
    for (const sql of [
      '', ' ; ', 'select 1', 'insert into t values ($1)', 'with x as (select 1) select * from x', "select 'rollback'", "select '; rollback'", "select E'\\'; rollback'", 'select $$; rollback$$', 'select $q$; commit $q$',
      'select ";rollback"', '-- ; rollback', '/* ; rollback */ select 1', 'select 1 /* ; /* x */ rollback */', 'update t set "end" = 1', 'select begin from t', 'beginning', 'commit_log', "set local lock_timeout = '1s'",
      'prepare x as select 1', 'select case when true then 1 end',
    ]) expect(transactionControlIn(sql), JSON.stringify(sql)).toBeUndefined();
  });
});
