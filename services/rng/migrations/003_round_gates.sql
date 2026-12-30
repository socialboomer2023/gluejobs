-- Rounds whose draws have to wait. A round that is put on hold is not drawn before it is released: the game engine holds a round
-- before anybody can bet on it, and releases it when betting has ended. So nobody can learn a result that can still be bet on.
--
-- Hash-chained in id order like the other logs. Every append happens under the lock of `chain_head`, which also orders the draws, so
-- `after_seq` (the last entry of the draw log at that moment) says exactly, and without any clock, which draws came before a release.
create table round_gates (
  id         bigserial   primary key check (id > 0),
  round_id   text        not null,
  action     text        not null check (action in ('hold', 'release')),
  after_seq  bigint      not null check (after_seq >= 0),
  prev_hash  text        not null,
  hash       text        not null,
  created_at timestamptz not null,
  unique (round_id, action)
);

create table gate_head (
  id        integer primary key check (id = 1),
  last_hash text   not null,
  last_id   bigint not null
);
insert into gate_head (id, last_hash, last_id) values (1, repeat('0', 64), 0);

create trigger round_gates_immutable before update or delete on round_gates for each row execute function forbid_mutation();
create trigger round_gates_no_truncate before truncate on round_gates for each statement execute function forbid_mutation();

-- The service refuses such a draw itself, with a typed error. This is the second line.
create function draw_log_gate() returns trigger language plpgsql as $$
begin
  if exists (select 1 from round_gates where round_id = new.round_id and action = 'hold')
     and not exists (select 1 from round_gates where round_id = new.round_id and action = 'release') then
    raise exception 'the round is on hold' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger draw_log_gate before insert on draw_log for each row execute function draw_log_gate();
