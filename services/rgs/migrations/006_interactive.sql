-- Games in which players decide between the cards. A round goes OPEN, LOCKED, DEALING, PLAYING, DEALER, RESOLVED, SETTLING, SETTLED.
-- Which game a round has is told by `decision_ms`: only rounds with decisions have it.

alter table tables add column decision_ms int check (decision_ms > 0); -- how long a player may think
alter table tables add column result_pause_ms int not null default 0 check (result_pause_ms >= 0); -- at least so long after a result the next round opens

alter table rounds drop constraint rounds_state_check;
alter table rounds add constraint rounds_state_check check (state in ('OPEN', 'LOCKED', 'DRAWING', 'DEALING', 'PLAYING', 'DEALER', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'));
alter table rounds drop constraint rounds_void_reason_check;
alter table rounds add constraint rounds_void_reason_check check (void_reason in ('draw_timeout', 'not_played', 'operator', 'predrawn', 'no_bets'));

alter table rounds add column decision_ms      int check (decision_ms > 0);
alter table rounds add column stake_wait_ms    int check (stake_wait_ms >= 0);
-- The round that drew the shoe, which is this one unless a shoe serves several rounds.
alter table rounds add column shoe_round_id    text references rounds (round_id);
alter table rounds add column shoe_start       int check (shoe_start >= 0);
-- Known when the round opens if the shoe exists by then, otherwise with the first cards.
alter table rounds add column shoe_commitment  text check (shoe_commitment ~ '^[0-9a-f]{64}$');
alter table rounds add column shoe_end         int check (shoe_end > shoe_start);
-- On the round that drew the shoe: no further round uses it, and its order may be told.
alter table rounds add column shoe_finished_at timestamptz;
alter table rounds add column dealt_at         timestamptz;
alter table rounds add column played_at        timestamptz; -- nobody has to decide any more
alter table rounds add column actions_count    int  not null default 0;
alter table rounds add column actions_hash     text not null default repeat('0', 64);
alter table rounds add constraint rounds_interactive_check check (num_nonnulls(decision_ms, stake_wait_ms, shoe_round_id, shoe_start) in (0, 4));
alter table rounds add constraint rounds_play_check check (
  (decision_ms is not null or (num_nonnulls(shoe_commitment, shoe_end, shoe_finished_at, dealt_at, played_at) = 0 and actions_count = 0 and state not in ('DEALING', 'PLAYING', 'DEALER')))
  and (decision_ms is null or (
    state <> 'DRAWING'
    and (dealt_at is not null) = (state in ('PLAYING', 'DEALER', 'RESOLVED', 'SETTLING', 'SETTLED'))
    and (played_at is not null) = (state in ('DEALER', 'RESOLVED', 'SETTLING', 'SETTLED'))
    and (shoe_end is not null) = (state in ('RESOLVED', 'SETTLING', 'SETTLED'))
    and (dealt_at is null or shoe_commitment is not null))));
create index rounds_shoe_idx on rounds (shoe_round_id, sequence) where shoe_round_id is not null;

-- Stakes that follow a bet: a double, a split, insurance. Each is a bet with a reservation of its own.
alter table bets add column parent_bet_id text references bets (bet_id);
alter table bets add column seat int check (seat >= 0);
-- What the bet adds to the exposure of the round, if not `max_payout`: the first stake counts for all that may follow, and those for nothing.
alter table bets add column exposure bigint check (exposure >= 0);
alter table bets add constraint bets_parent_check check (parent_bet_id is null or (seat is not null and exposure = 0));
-- One stake on a seat. A bet that was refused gives it back.
create unique index bets_seat_idx on bets (round_id, seat) where seat is not null and parent_bet_id is null and state in ('PENDING', 'ACCEPTED', 'SETTLED', 'VOIDED');
create unique index bets_pending_extra_idx on bets (round_id, seat) where parent_bet_id is not null and state = 'PENDING';

-- What was decided, in the order that counts. With the draws, the configuration and the bets this is all there is to know about a hand:
-- its state is worked out from them and stored nowhere.
create table round_actions (
  round_id     text        not null references rounds (round_id),
  seq          int         not null check (seq > 0),
  seat         int         not null check (seat >= 0),
  turn         int         not null check (turn >= 0), -- how many actions the seat had made before
  hand         int         not null check (hand >= 0),
  action       text        not null,
  action_id    text        not null, -- the client's; '#' and the seq for an automatic one
  automatic    boolean     not null,
  bet_id       text        unique references bets (bet_id), -- the stake that was taken for it
  requested_at timestamptz not null, -- for an action with a stake, when it was asked for
  at           timestamptz not null,
  state_hash   text        not null,
  prev_hash    text        not null,
  hash         text        not null,
  primary key (round_id, seq),
  unique (round_id, seat, turn),
  unique (round_id, seat, action_id),
  check (automatic = (left(action_id, 1) = '#')),
  check (not automatic or bet_id is null),
  check (requested_at <= at)
);

create function round_actions_guard() returns trigger language plpgsql as $$
declare
  r record;
begin
  select state, actions_count, actions_hash into r from rounds where round_id = new.round_id;
  if r.state is distinct from 'PLAYING' then perform rgs_refuse('actions belong to a round that is being played'); end if;
  if new.seq <> r.actions_count + 1 or new.prev_hash <> r.actions_hash then perform rgs_refuse('an action follows the last one'); end if;
  if new.bet_id is not null and not exists (select 1 from bets where bet_id = new.bet_id and round_id = new.round_id and seat = new.seat and parent_bet_id is not null and state = 'ACCEPTED') then
    perform rgs_refuse('the stake of an action has to be accepted');
  end if;
  if not exists (select 1 from bets where round_id = new.round_id and seat = new.seat and parent_bet_id is null and state = 'ACCEPTED') then perform rgs_refuse('nobody plays at this seat'); end if;
  return new;
end $$;
create trigger round_actions_guard before insert on round_actions for each row execute function round_actions_guard();
create trigger round_actions_append_only before update or delete on round_actions for each row execute function rgs_append_only();
create trigger round_actions_no_truncate before truncate on round_actions for each statement execute function rgs_append_only();

create function rounds_play_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.actions_count <> 0 or num_nonnulls(new.shoe_end, new.shoe_finished_at, new.dealt_at, new.played_at) > 0 then perform rgs_refuse('a round begins without cards'); end if;
    if new.shoe_round_id = new.round_id and (new.shoe_commitment is not null or new.shoe_start <> 0) then perform rgs_refuse('a new shoe is unknown and begins at its beginning'); end if;
    if new.shoe_round_id <> new.round_id then
      if new.shoe_commitment is null then perform rgs_refuse('a shoe that exists is committed to before betting'); end if;
      if not exists (select 1 from rounds s where s.round_id = new.shoe_round_id and s.shoe_round_id = s.round_id and s.table_id = new.table_id and s.config_key = new.config_key and s.config_version = new.config_version
                       and s.shoe_commitment = new.shoe_commitment and s.shoe_finished_at is null)
         or new.shoe_start is distinct from (select p.shoe_end from rounds p where p.shoe_round_id = new.shoe_round_id and p.state <> 'VOIDED' order by p.sequence desc limit 1) then
        perform rgs_refuse('a round goes on with a shoe where the round before it has ended');
      end if;
    end if;
    return new;
  end if;
  if (new.decision_ms, new.stake_wait_ms, new.shoe_round_id, new.shoe_start) is distinct from (old.decision_ms, old.stake_wait_ms, old.shoe_round_id, old.shoe_start) then perform rgs_refuse('what a round is played with cannot change'); end if;
  if (old.shoe_commitment is not null and new.shoe_commitment is distinct from old.shoe_commitment) or (old.shoe_end is not null and new.shoe_end is distinct from old.shoe_end)
     or (old.shoe_finished_at is not null and new.shoe_finished_at is distinct from old.shoe_finished_at)
     or (old.dealt_at is not null and new.dealt_at is distinct from old.dealt_at) or (old.played_at is not null and new.played_at is distinct from old.played_at) then
    perform rgs_refuse('a recorded result cannot change');
  end if;
  if new.shoe_finished_at is distinct from old.shoe_finished_at and (new.shoe_round_id <> new.round_id or exists (select 1 from rounds where shoe_round_id = new.round_id and round_id <> new.round_id and state not in ('RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'))
     or new.state not in ('RESOLVED', 'SETTLING', 'SETTLED')) then
    perform rgs_refuse('a shoe in use is not finished');
  end if;
  if (new.actions_count, new.actions_hash) is distinct from (old.actions_count, old.actions_hash) and not exists (select 1 from round_actions where round_id = new.round_id and seq = new.actions_count and seq = old.actions_count + 1 and hash = new.actions_hash) then
    perform rgs_refuse('the log of the actions only grows');
  end if;
  if old.state = 'PLAYING' and new.state <> 'PLAYING' and exists (select 1 from bets where round_id = new.round_id and state = 'PENDING') then perform rgs_refuse('a stake is still being taken'); end if;
  if new.state = 'VOIDED' and old.state <> 'VOIDED' then
    if new.void_reason = 'no_bets' and exists (select 1 from bets where round_id = new.round_id and accepted_at is not null) then perform rgs_refuse('there are bets'); end if;
    if new.void_reason <> 'no_bets' and new.shoe_round_id <> new.round_id then perform rgs_refuse('the cards of this round exist already'); end if;
  end if;
  return new;
end $$;
create trigger rounds_play_guard before insert or update on rounds for each row execute function rounds_play_guard();

-- The guards of 001, 002 and 003 with what is new. Everything else is as it was.
create or replace function rounds_guard() returns trigger language plpgsql as $$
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
    if (old.state, new.state) not in (('OPEN', 'LOCKED'), ('OPEN', 'VOIDED'), ('LOCKED', 'DRAWING'), ('LOCKED', 'VOIDED'), ('DRAWING', 'RESOLVED'), ('DRAWING', 'VOIDED'), ('RESOLVED', 'SETTLING'), ('SETTLING', 'SETTLED'),
      ('LOCKED', 'DEALING'), ('DEALING', 'PLAYING'), ('DEALING', 'DEALER'), ('DEALING', 'VOIDED'), ('PLAYING', 'DEALER'), ('DEALER', 'RESOLVED')) then
      perform rgs_refuse(format('a round cannot go from %s to %s', old.state, new.state));
    end if;
    if new.state = 'VOIDED' and exists (select 1 from round_draws where round_id = new.round_id) then perform rgs_refuse('a drawn round cannot be voided'); end if;
    if new.state in ('RESOLVED', 'PLAYING', 'DEALER') and not exists (select 1 from round_draws where round_id = coalesce(new.shoe_round_id, new.round_id)) then perform rgs_refuse('a round without draws has no result'); end if;
    if new.state = 'RESOLVED' and exists (select 1 from bets where round_id = new.round_id and state = 'ACCEPTED' and payout is null) then perform rgs_refuse('every accepted bet needs a payout'); end if;
  end if;
  if new.finished_at is not null and old.finished_at is null and exists (select 1 from bets where round_id = new.round_id and closed_at is null) then
    perform rgs_refuse('a round with open bets is not finished');
  end if;
  return new;
end $$;

create or replace function round_draws_guard() returns trigger language plpgsql as $$
begin
  if coalesce((select state from rounds where round_id = new.round_id and coalesce(shoe_round_id, round_id) = round_id), '') not in ('DRAWING', 'DEALING') then perform rgs_refuse('draws belong to a round that is being drawn'); end if;
  return new;
end $$;

create or replace function bets_guard() returns trigger language plpgsql as $$
declare
  round_state text;
begin
  if tg_op = 'UPDATE' and new.state = old.state and new.payout is not distinct from old.payout then
    round_state := null; -- not needed
  else
    select state into round_state from rounds where round_id = new.round_id;
  end if;
  if tg_op = 'INSERT' then
    if new.state <> 'PENDING' or new.payout is not null then perform rgs_refuse('a bet begins PENDING in an open round'); end if;
    if new.parent_bet_id is null then
      if round_state is distinct from 'OPEN' then perform rgs_refuse('a bet begins PENDING in an open round'); end if;
    elsif round_state is distinct from 'PLAYING' or not exists (select 1 from bets p where p.bet_id = new.parent_bet_id and p.parent_bet_id is null and p.state = 'ACCEPTED'
        and (p.round_id, p.player_id, p.currency, p.seat) = (new.round_id, new.player_id, new.currency, new.seat)) then
      perform rgs_refuse('a further stake belongs to an accepted bet of the same player in a round that is being played');
    end if;
    return new;
  end if;
  if (new.seq, new.bet_id, new.round_id, new.player_id, new.bet_key, new.request_hash, new.currency, new.amount, new.bet_type, new.position, new.selection, new.max_payout, new.created_at)
     is distinct from
     (old.seq, old.bet_id, old.round_id, old.player_id, old.bet_key, old.request_hash, old.currency, old.amount, old.bet_type, old.position, old.selection, old.max_payout, old.created_at)
     or (new.parent_bet_id, new.seat, new.exposure) is distinct from (old.parent_bet_id, old.seat, old.exposure) then
    perform rgs_refuse('a bet cannot change');
  end if;
  if (old.payout is not null and new.payout is distinct from old.payout) or (old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at)
     or (old.closed_at is not null and new.closed_at is distinct from old.closed_at) then
    perform rgs_refuse('the result of a bet cannot change');
  end if;
  if old.payout is null and new.payout is not null and coalesce(round_state, '') not in ('DRAWING', 'DEALER') then perform rgs_refuse('payouts are fixed together with the result'); end if;
  if new.state <> old.state then
    if (old.state, new.state) not in (('PENDING', 'ACCEPTED'), ('PENDING', 'REJECTED'), ('PENDING', 'CANCELLING'), ('CANCELLING', 'CANCELLED'), ('ACCEPTED', 'SETTLED'), ('ACCEPTED', 'VOIDED')) then
      perform rgs_refuse(format('a bet cannot go from %s to %s', old.state, new.state));
    end if;
    if (new.state = 'ACCEPTED' and round_state <> (case when new.parent_bet_id is null then 'OPEN' else 'PLAYING' end)) or (new.state = 'SETTLED' and round_state <> 'SETTLING') or (new.state = 'VOIDED' and round_state <> 'VOIDED') then
      perform rgs_refuse(format('a bet cannot become %s in a round that is %s', new.state, round_state));
    end if;
  end if;
  return new;
end $$;

create or replace function round_exposure_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if (new.round_id, new.currency) is distinct from (old.round_id, old.currency) then perform rgs_refuse('an exposure belongs to its round and currency'); end if;
    if new.liability >= old.liability then return new; end if;
  end if;
  if new.liability < (select coalesce(sum(coalesce(exposure, max_payout)), 0) from bets where round_id = new.round_id and currency = new.currency and state in ('PENDING', 'ACCEPTED', 'SETTLED', 'VOIDED')) then
    perform rgs_refuse('the exposure cannot be less than the worst case of the bets');
  end if;
  return new;
end $$;

create or replace function rounds_draw_request_guard() returns trigger language plpgsql as $$
begin
  if new.draw_requested_at is distinct from old.draw_requested_at and (old.draw_requested_at is not null or new.draw_requested_at is null or new.state not in ('DRAWING', 'DEALING') or coalesce(new.shoe_round_id, new.round_id) <> new.round_id) then
    perform rgs_refuse('the first request for the draws is recorded once, while the round is being drawn');
  end if;
  return new;
end $$;
