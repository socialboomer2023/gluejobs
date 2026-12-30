-- Game engine. Run the service as a role that does not own the tables and has neither TRIGGER nor TRUNCATE: owners and superusers
-- can switch the triggers off. The hash chain of each round and `verifyRound` are the detective control for that case.

create function rgs_refuse(what text) returns void language plpgsql as $$
begin
  raise exception 'rgs: %', what using errcode = '55000';
end $$;

create function rgs_append_only() returns trigger language plpgsql as $$
begin
  perform rgs_refuse(format('%s on %s is not allowed', tg_op, tg_table_name));
  return null;
end $$;

-- ---- data that decides ----

-- One immutable row per version. A round names the exact version that it is played with.
create table game_configs (
  config_key     text        not null check (config_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  version        int         not null check (version > 0),
  game_id        text        not null,
  game_version   text        not null,
  config         jsonb       not null,
  config_hash    text        not null check (config_hash ~ '^[0-9a-f]{64}$'),
  rtp_report     jsonb       not null, -- the theoretical RTP of every bet type, as checked when the version was created
  effective_from timestamptz not null,
  created_by     text        not null,
  created_at     timestamptz not null,
  primary key (config_key, version)
);

create table tables (
  table_id          text        primary key check (table_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  game_id           text        not null,
  config_key        text        not null,
  mode              text        not null check (mode in ('live', 'instant')),
  draw_mode         text        not null check (draw_mode in ('standard', 'fair')),
  status            text        not null check (status in ('open', 'closed')),
  betting_window_ms int         not null check (betting_window_ms > 0),
  cadence_ms        int         check (cadence_ms >= betting_window_ms),
  draw_deadline_ms  int         not null check (draw_deadline_ms > 0),
  last_sequence     bigint      not null default 0,
  created_at        timestamptz not null,
  check ((cadence_ms is not null) = (mode = 'live')),
  check ((draw_mode = 'fair') = (mode = 'instant')) -- a fair round needs the seed of its one player
);

create table operator_actions (
  id     bigserial   primary key,
  at     timestamptz not null,
  actor  text        not null,
  action text        not null,
  target text        not null,
  detail jsonb       not null
);

-- ---- rounds ----

create table rounds (
  round_id         text        primary key check (round_id ~ '^[A-Za-z0-9_.:-]{1,100}$'),
  table_id         text        not null references tables (table_id),
  sequence         bigint      not null check (sequence > 0),
  mode             text        not null check (mode in ('live', 'instant')),
  draw_mode        text        not null check (draw_mode in ('standard', 'fair')),
  game_id          text        not null,
  game_version     text        not null,
  rules_version    text        not null,
  config_key       text        not null,
  config_version   int         not null,
  draw_plan        jsonb       not null,
  player_id        text, -- instant rounds only
  round_key        text, -- instant rounds only: the caller's idempotency key
  commitment       text        check (commitment ~ '^[0-9a-f]{64}$'),
  client_seed      text,
  server_seed      text        check (server_seed ~ '^[0-9a-f]{64}$'), -- only after the RNG service has revealed it
  state            text        not null check (state in ('OPEN', 'LOCKED', 'DRAWING', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED')),
  opened_at        timestamptz not null,
  closes_at        timestamptz not null check (closes_at > opened_at),
  draw_deadline_ms int         not null check (draw_deadline_ms > 0),
  locked_at        timestamptz,
  draw_deadline_at timestamptz,
  resolved_at      timestamptz,
  finished_at      timestamptz, -- every bet is closed: the round is settled, or voided and refunded
  void_reason      text        check (void_reason in ('draw_timeout', 'not_played', 'operator')),
  outcome          jsonb,
  outcome_hash     text        check (outcome_hash ~ '^[0-9a-f]{64}$'),
  -- When a worker should look at the round next. Claiming a round moves this into the future. Null: nothing left to do.
  due_at           timestamptz,
  attempts         int         not null default 0, -- failures in a row
  bets_count       int         not null default 0, -- every bet that was ever stored, refused ones included
  -- The end of the chain in round_events, so that events cut off at the end are noticed.
  events_count     int         not null default 0,
  events_hash      text        not null default repeat('0', 64),
  unique (table_id, sequence),
  unique (player_id, round_key),
  foreign key (config_key, config_version) references game_configs (config_key, version),
  check ((player_id is not null) = (mode = 'instant') and (round_key is not null) = (mode = 'instant')),
  check ((commitment is not null) = (draw_mode = 'fair')),
  check (client_seed is null or draw_mode = 'fair'),
  check ((void_reason is not null) = (state = 'VOIDED')),
  check ((outcome is not null) = (state in ('RESOLVED', 'SETTLING', 'SETTLED')) and (outcome is null) = (outcome_hash is null) and (outcome is null) = (resolved_at is null)),
  check ((draw_deadline_at is null) = (locked_at is null)),
  check (locked_at is not null or state in ('OPEN', 'VOIDED')),
  check ((state = 'SETTLED') <= (finished_at is not null) and (finished_at is null or state in ('SETTLED', 'VOIDED')))
);
create index rounds_due_idx on rounds (due_at) where due_at is not null;
create index rounds_unfinished_idx on rounds (state) where finished_at is null;
create index rounds_unplayed_idx on rounds (player_id) where state = 'OPEN' and mode = 'instant';

-- The draws of a round, in the order of its plan. The primary key is what makes a second set of draws impossible.
create table round_draws (
  round_id   text        not null references rounds (round_id),
  idx        int         not null check (idx >= 0),
  purpose    text        not null,
  draw_seq   int         not null check (draw_seq >= 0),
  mode       text        not null check (mode in ('standard', 'fair')),
  draw_id    text        not null unique, -- in the log of the RNG service
  log_seq    bigint      not null,
  value      jsonb       not null,
  created_at timestamptz not null,
  primary key (round_id, idx),
  unique (round_id, purpose, draw_seq)
);

-- Everything that happened to a round, hash-chained per round.
create table round_events (
  round_id  text        not null references rounds (round_id),
  seq       int         not null check (seq > 0),
  type      text        not null,
  data      jsonb       not null,
  at        timestamptz not null,
  prev_hash text        not null,
  hash      text        not null,
  primary key (round_id, seq)
);

-- ---- bets ----

create table bets (
  seq             bigserial   unique,
  bet_id          text        primary key, -- also the id of the reservation in the wallet
  round_id        text        not null references rounds (round_id),
  player_id       text        not null,
  bet_key         text        not null,
  request_hash    text        not null,
  currency        text        not null,
  amount          bigint      not null check (amount > 0),
  bet_type        text        not null,
  position        text        not null,
  selection       jsonb       not null,
  max_payout      bigint      not null check (max_payout >= 0),
  state           text        not null check (state in ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLING', 'CANCELLED', 'SETTLED', 'VOIDED')),
  attempts        int         not null default 1, -- times that the wallet was asked for the stake
  last_attempt_at timestamptz not null,
  refusal         jsonb, -- {"code", "message", "detail"}: the answer to every retry of a bet that was not accepted
  payout          bigint      check (payout >= 0 and payout <= max_payout),
  created_at      timestamptz not null,
  accepted_at     timestamptz,
  closed_at       timestamptz,
  due_at          timestamptz, -- not before this is closing tried again
  close_attempts  int         not null default 0,
  last_error      text, -- a code, for operators
  unique (round_id, player_id, bet_key),
  check ((closed_at is not null) = (state in ('REJECTED', 'CANCELLED', 'SETTLED', 'VOIDED'))),
  check ((accepted_at is not null) = (state in ('ACCEPTED', 'SETTLED', 'VOIDED'))),
  check (state <> 'SETTLED' or payout is not null),
  check (payout is null or state in ('ACCEPTED', 'SETTLED'))
);
create index bets_open_idx on bets (round_id, seq) where closed_at is null;
create index bets_player_idx on bets (player_id, seq);

-- Worst case of the live bets of a round, per currency: what the exposure cap limits.
create table round_exposure (
  round_id  text   not null references rounds (round_id),
  currency  text   not null,
  liability bigint not null check (liability >= 0),
  primary key (round_id, currency)
);

-- ---- totals from events ----

create table rtp_totals (
  game_id        text   not null,
  config_key     text   not null,
  config_version int    not null,
  table_id       text   not null,
  currency       text   not null,
  bets           bigint         not null,
  wagered        numeric(60, 0) not null,
  paid           numeric(60, 0) not null,
  primary key (game_id, config_key, config_version, table_id, currency)
);

-- ---- guards ----

create function rounds_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.state <> 'OPEN' or new.client_seed is not null or new.server_seed is not null then perform rgs_refuse('a round begins OPEN and without seeds'); end if;
    return new;
  end if;
  if (new.round_id, new.table_id, new.sequence, new.mode, new.draw_mode, new.game_id, new.game_version, new.rules_version, new.config_key, new.config_version, new.draw_plan, new.opened_at, new.closes_at, new.draw_deadline_ms)
     is distinct from
     (old.round_id, old.table_id, old.sequence, old.mode, old.draw_mode, old.game_id, old.game_version, old.rules_version, old.config_key, old.config_version, old.draw_plan, old.opened_at, old.closes_at, old.draw_deadline_ms)
     or (new.player_id, new.round_key, new.commitment) is distinct from (old.player_id, old.round_key, old.commitment) then
    perform rgs_refuse('what a round is played with cannot change');
  end if;
  if (old.client_seed is not null and new.client_seed is distinct from old.client_seed) or (old.server_seed is not null and new.server_seed is distinct from old.server_seed)
     or (old.outcome is not null and (new.outcome, new.outcome_hash, new.resolved_at) is distinct from (old.outcome, old.outcome_hash, old.resolved_at))
     or (old.locked_at is not null and (new.locked_at, new.draw_deadline_at) is distinct from (old.locked_at, old.draw_deadline_at))
     or (old.finished_at is not null and new.finished_at is distinct from old.finished_at)
     or (old.void_reason is not null and new.void_reason is distinct from old.void_reason) then
    perform rgs_refuse('a recorded result cannot change');
  end if;
  if new.client_seed is distinct from old.client_seed and old.state <> 'OPEN' then perform rgs_refuse('a client seed is set when the round is played'); end if;
  if new.events_count < old.events_count or (new.events_count = old.events_count and new.events_hash <> old.events_hash) then perform rgs_refuse('the event chain only grows'); end if;
  if new.state <> old.state then
    if (old.state, new.state) not in (('OPEN', 'LOCKED'), ('OPEN', 'VOIDED'), ('LOCKED', 'DRAWING'), ('LOCKED', 'VOIDED'), ('DRAWING', 'RESOLVED'), ('DRAWING', 'VOIDED'), ('RESOLVED', 'SETTLING'), ('SETTLING', 'SETTLED')) then
      perform rgs_refuse(format('a round cannot go from %s to %s', old.state, new.state));
    end if;
    if new.state = 'VOIDED' and exists (select 1 from round_draws where round_id = new.round_id) then perform rgs_refuse('a drawn round cannot be voided'); end if;
    if new.state = 'RESOLVED' then
      if not exists (select 1 from round_draws where round_id = new.round_id) then perform rgs_refuse('a round without draws has no result'); end if;
      if exists (select 1 from bets where round_id = new.round_id and state = 'ACCEPTED' and payout is null) then perform rgs_refuse('every accepted bet needs a payout'); end if;
    end if;
  end if;
  if new.finished_at is not null and old.finished_at is null and exists (select 1 from bets where round_id = new.round_id and closed_at is null) then
    perform rgs_refuse('a round with open bets is not finished');
  end if;
  return new;
end $$;
create trigger rounds_guard before insert or update on rounds for each row execute function rounds_guard();

create function round_draws_guard() returns trigger language plpgsql as $$
begin
  if (select state from rounds where round_id = new.round_id) is distinct from 'DRAWING' then perform rgs_refuse('draws belong to a round that is being drawn'); end if;
  return new;
end $$;
create trigger round_draws_guard before insert on round_draws for each row execute function round_draws_guard();

create function bets_guard() returns trigger language plpgsql as $$
declare
  round_state text;
begin
  if tg_op = 'UPDATE' and new.state = old.state and new.payout is not distinct from old.payout then
    round_state := null; -- not needed
  else
    select state into round_state from rounds where round_id = new.round_id;
  end if;
  if tg_op = 'INSERT' then
    if new.state <> 'PENDING' or new.payout is not null or round_state is distinct from 'OPEN' then perform rgs_refuse('a bet begins PENDING in an open round'); end if;
    return new;
  end if;
  if (new.seq, new.bet_id, new.round_id, new.player_id, new.bet_key, new.request_hash, new.currency, new.amount, new.bet_type, new.position, new.selection, new.max_payout, new.created_at)
     is distinct from
     (old.seq, old.bet_id, old.round_id, old.player_id, old.bet_key, old.request_hash, old.currency, old.amount, old.bet_type, old.position, old.selection, old.max_payout, old.created_at) then
    perform rgs_refuse('a bet cannot change');
  end if;
  if (old.payout is not null and new.payout is distinct from old.payout) or (old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at)
     or (old.closed_at is not null and new.closed_at is distinct from old.closed_at) then
    perform rgs_refuse('the result of a bet cannot change');
  end if;
  if old.payout is null and new.payout is not null and round_state is distinct from 'DRAWING' then perform rgs_refuse('payouts are fixed together with the result'); end if;
  if new.state <> old.state then
    if (old.state, new.state) not in (('PENDING', 'ACCEPTED'), ('PENDING', 'REJECTED'), ('PENDING', 'CANCELLING'), ('CANCELLING', 'CANCELLED'), ('ACCEPTED', 'SETTLED'), ('ACCEPTED', 'VOIDED')) then
      perform rgs_refuse(format('a bet cannot go from %s to %s', old.state, new.state));
    end if;
    if (new.state = 'ACCEPTED' and round_state <> 'OPEN') or (new.state = 'SETTLED' and round_state <> 'SETTLING') or (new.state = 'VOIDED' and round_state <> 'VOIDED') then
      perform rgs_refuse(format('a bet cannot become %s in a round that is %s', new.state, round_state));
    end if;
  end if;
  return new;
end $$;
create trigger bets_guard before insert or update on bets for each row execute function bets_guard();

create trigger game_configs_append_only before update or delete on game_configs for each row execute function rgs_append_only();
create trigger operator_actions_append_only before update or delete on operator_actions for each row execute function rgs_append_only();
create trigger round_draws_append_only before update or delete on round_draws for each row execute function rgs_append_only();
create trigger round_events_append_only before update or delete on round_events for each row execute function rgs_append_only();
create trigger rounds_no_delete before delete on rounds for each row execute function rgs_append_only();
create trigger bets_no_delete before delete on bets for each row execute function rgs_append_only();

create trigger game_configs_no_truncate before truncate on game_configs for each statement execute function rgs_append_only();
create trigger operator_actions_no_truncate before truncate on operator_actions for each statement execute function rgs_append_only();
create trigger round_draws_no_truncate before truncate on round_draws for each statement execute function rgs_append_only();
create trigger round_events_no_truncate before truncate on round_events for each statement execute function rgs_append_only();
create trigger rounds_no_truncate before truncate on rounds for each statement execute function rgs_append_only();
create trigger bets_no_truncate before truncate on bets for each statement execute function rgs_append_only();
