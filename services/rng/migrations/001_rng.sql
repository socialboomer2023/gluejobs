-- RNG service schema. Run the service as a non-owner role without TRIGGER or TRUNCATE privileges: owners and superusers
-- can disable the triggers below, so `audit` is the detective control and these triggers are the preventive one.

create function forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'rng records are append-only (% on %)', tg_op, tg_table_name using errcode = '55000';
end $$;

-- `seq` and `id` below come from sequences, and a rolled-back transaction keeps the number it took: gaps are normal. Whether
-- an entry is missing is decided by the hash chain (every entry names the hash of the one before it), never by the numbers.

-- One row per (re)seed of the generator: a commitment (hash) of the seed, never the seed. Hash-chained in id order.
create table reseed_log (
  id         bigserial primary key check (id > 0),
  event_id   text        not null unique check (event_id ~ '^[0-9a-f]{32}$'), -- random, one per reseed: repeating an insert is harmless
  reason     text        not null check (reason in ('init', 'schedule', 'manual')),
  commitment text        not null unique check (commitment ~ '^[0-9a-f]{64}$'), -- unique: no seed is ever used twice
  prev_hash  text        not null,
  hash       text        not null,
  created_at timestamptz not null
);

-- Single row: the end of the reseed chain, updated with every insert, so that deleting the newest entries is detected.
create table reseed_head (
  id        integer primary key check (id = 1),
  last_hash text   not null,
  last_id   bigint not null
);
insert into reseed_head (id, last_hash, last_id) values (1, repeat('0', 64), 0);

-- Every draw ever made, hash-chained. Standard draws are idempotent per (round, purpose, draw_seq).
create table draw_log (
  seq              bigserial primary key check (seq > 0),
  draw_id          uuid        not null unique,
  round_id         text        not null,
  purpose          text        not null,
  draw_seq         integer     not null check (draw_seq >= 0),
  mode             text        not null check (mode in ('standard', 'fair')),
  request_hash     text        not null,
  request          jsonb       not null,
  value            jsonb       not null,
  round_commitment text, -- fair draws only: the round's commitment and client seed at the time of the draw
  client_seed      text,
  reseed_event_id  text, -- standard draws only: reseed_log.event_id of the seed (no foreign key; the audit checks it)
  prev_hash        text        not null,
  hash             text        not null,
  created_at       timestamptz not null,
  unique (round_id, purpose, draw_seq),
  check ((round_commitment is not null) = (mode = 'fair')),
  check ((client_seed is not null) = (mode = 'fair')),
  check ((reseed_event_id is not null) = (mode = 'standard'))
);
create index draw_log_round_idx on draw_log (round_id, seq);

-- Single row; locking it serialises appends so the chain stays linear.
create table chain_head (
  id        integer primary key check (id = 1),
  last_hash text   not null,
  last_seq  bigint not null
);
insert into chain_head (id, last_hash, last_seq) values (1, repeat('0', 64), 0);

-- Provably-fair rounds. The server seed is stored sealed (AES-256-GCM) until reveal.
create table rounds (
  round_id      text primary key,
  state         text        not null check (state in ('COMMITTED', 'CLOSED', 'REVEALED')),
  commitment    text        not null check (commitment ~ '^[0-9a-f]{64}$'),
  client_seed   text, -- null until the player supplies it, after the commitment was published; never changes afterwards
  sealed_seed   bytea       not null,
  revealed_seed text check (revealed_seed ~ '^[0-9a-f]{64}$'), -- null until reveal
  created_at    timestamptz not null,
  closed_at     timestamptz,
  revealed_at   timestamptz,
  check ((closed_at is not null) = (state in ('CLOSED', 'REVEALED'))),
  check ((revealed_at is not null) = (state = 'REVEALED')),
  check ((revealed_seed is not null) = (state = 'REVEALED'))
);

-- What was committed never changes, and a round only moves COMMITTED -> CLOSED -> REVEALED, one step per update. The client seed is
-- set once, from null to a value, by an update of a COMMITTED round that changes nothing else.
create function guard_round_update() returns trigger language plpgsql as $$
begin
  if (new.round_id, new.commitment, new.sealed_seed, new.created_at)
     is distinct from (old.round_id, old.commitment, old.sealed_seed, old.created_at) then
    raise exception 'a round commitment is immutable' using errcode = '55000';
  end if;
  if new.client_seed is distinct from old.client_seed then
    if old.client_seed is null and old.state = 'COMMITTED' and new.state = 'COMMITTED'
       and (new.closed_at, new.revealed_seed, new.revealed_at) is not distinct from (old.closed_at, old.revealed_seed, old.revealed_at) then
      return new;
    end if;
    raise exception 'the client seed of a round is set once, while it is open' using errcode = '55000';
  end if;
  if old.state = 'COMMITTED' and new.state = 'CLOSED'
     and new.closed_at is not null and new.revealed_seed is null and new.revealed_at is null then
    return new;
  end if;
  if old.state = 'CLOSED' and new.state = 'REVEALED'
     and new.closed_at is not distinct from old.closed_at and new.revealed_seed is not null and new.revealed_at is not null then
    return new;
  end if;
  raise exception 'invalid round update (% -> %)', old.state, new.state using errcode = '55000';
end $$;

create trigger draw_log_immutable before update or delete on draw_log for each row execute function forbid_mutation();
create trigger draw_log_no_truncate before truncate on draw_log for each statement execute function forbid_mutation();
create trigger reseed_log_immutable before update or delete on reseed_log for each row execute function forbid_mutation();
create trigger reseed_log_no_truncate before truncate on reseed_log for each statement execute function forbid_mutation();
create trigger rounds_guard before update on rounds for each row execute function guard_round_update();
create trigger rounds_no_delete before delete on rounds for each row execute function forbid_mutation();
create trigger rounds_no_truncate before truncate on rounds for each statement execute function forbid_mutation();
