-- An allowance that is asked for again before its ledger entry was counted is decided again, and each decision has its row. The
-- first is attempt 1. A denial is the last one: it is final, whatever the row in `authorizations` said first.
alter table decisions
  add column attempt int  not null default 1 check (attempt > 0),
  add column reason  text;
alter table decisions
  drop constraint decisions_kind_subject_id_key,
  add constraint decisions_attempt_key unique (kind, subject_id, attempt);
