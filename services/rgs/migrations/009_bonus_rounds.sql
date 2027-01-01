-- Rounds whose first draws can lead to further ones, such as the bonus of a money wheel: OPEN, LOCKED, DRAWING, BONUS, RESOLVED, SETTLING, SETTLED.
-- What the first draws have led to is stored, and told, before the further ones are made.

alter table rounds drop constraint rounds_state_check;
alter table rounds add constraint rounds_state_check check (state in ('OPEN', 'LOCKED', 'DRAWING', 'BONUS', 'DEALING', 'PLAYING', 'DEALER', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'));
alter table rounds drop constraint rounds_void_reason_check;
alter table rounds add constraint rounds_void_reason_check check (void_reason in ('draw_timeout', 'not_played', 'operator', 'predrawn', 'no_bets', 'shoe_damaged', 'cannot_finish'));

alter table rounds add column stage        jsonb; -- what is known after the first draws: {"results", "display"}
alter table rounds add column stage_plan   jsonb; -- the further draws
alter table rounds add column stage_due_at timestamptz; -- not before this they are made
alter table rounds add column show_ms      int not null default 0 check (show_ms >= 0); -- how long the result takes to be shown; the next round waits for that
alter table rounds add constraint rounds_stage_check check (
  num_nonnulls(stage, stage_plan, stage_due_at) in (0, 3)
  and (state <> 'BONUS' or stage is not null)
  and (stage is null or (state in ('BONUS', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED') and mode = 'live' and decision_ms is null and shoe_round_id is null)));

-- What a bet would have got without the most that one player can win in a round. Only where that has cut the payout.
alter table bets add column full_payout bigint;
alter table bets add constraint bets_full_payout_check check (full_payout is null or (payout is not null and full_payout > payout));

create function rounds_stage_guard() returns trigger language plpgsql as $$
declare
  drawn int;
begin
  if tg_op = 'INSERT' then
    if new.stage is not null or new.show_ms <> 0 then perform rgs_refuse('a round begins without a result'); end if;
    return new;
  end if;
  if (new.stage, new.stage_plan, new.stage_due_at) is distinct from (old.stage, old.stage_plan, old.stage_due_at) and not (old.state = 'DRAWING' and new.state = 'BONUS') then perform rgs_refuse('what the first draws have led to is recorded once'); end if;
  if new.show_ms is distinct from old.show_ms and not (new.state = 'RESOLVED' and old.state <> 'RESOLVED') then perform rgs_refuse('a recorded result cannot change'); end if;
  if new.state <> old.state and (new.state = 'BONUS' or (new.state = 'RESOLVED' and old.state = 'BONUS')) then
    select count(*) into drawn from round_draws where round_id = new.round_id;
    if drawn <> jsonb_array_length(new.draw_plan) + (case when new.state = 'BONUS' then 0 else jsonb_array_length(new.stage_plan) end) then perform rgs_refuse('the draws are not complete, or there are too many'); end if;
  end if;
  return new;
end $$;
create trigger rounds_stage_guard before insert or update on rounds for each row execute function rounds_stage_guard();

create function bets_full_payout_guard() returns trigger language plpgsql as $$
begin
  if new.full_payout is distinct from old.full_payout and (old.payout is not null or new.payout is null) then perform rgs_refuse('the result of a bet cannot change'); end if;
  return new;
end $$;
create trigger bets_full_payout_guard before update on bets for each row execute function bets_full_payout_guard();

-- As in 006, with the state BONUS and the reason `cannot_finish`. Everything else is as it was.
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
      ('LOCKED', 'DEALING'), ('DEALING', 'PLAYING'), ('DEALING', 'DEALER'), ('DEALING', 'VOIDED'), ('PLAYING', 'DEALER'), ('DEALER', 'RESOLVED'),
      ('DRAWING', 'BONUS'), ('BONUS', 'RESOLVED'), ('BONUS', 'VOIDED')) then
      perform rgs_refuse(format('a round cannot go from %s to %s', old.state, new.state));
    end if;
    if new.state = 'VOIDED' and new.void_reason = 'cannot_finish' then
      if new.decision_ms is not null or new.shoe_round_id is not null or not exists (select 1 from round_draws where round_id = new.round_id) then perform rgs_refuse('only a round that was drawn can be impossible to finish'); end if;
      if not exists (select 1 from operator_actions r join operator_actions c on c.target = r.target where r.target = new.round_id and r.action = 'stuck_round_reported' and c.action = 'stuck_round_confirmed' and lower(btrim(r.actor)) <> lower(btrim(c.actor))) then
        perform rgs_refuse('a drawn round is only called off by two people');
      end if;
    elsif new.state = 'VOIDED' and exists (select 1 from round_draws where round_id = new.round_id) then perform rgs_refuse('a drawn round cannot be voided');
    end if;
    if new.state in ('RESOLVED', 'PLAYING', 'DEALER') and not exists (select 1 from round_draws where round_id = coalesce(new.shoe_round_id, new.round_id)) then perform rgs_refuse('a round without draws has no result'); end if;
    if new.state = 'RESOLVED' and exists (select 1 from bets where round_id = new.round_id and state = 'ACCEPTED' and payout is null) then perform rgs_refuse('every accepted bet needs a payout'); end if;
  end if;
  if new.finished_at is not null and old.finished_at is null and exists (select 1 from bets where round_id = new.round_id and closed_at is null) then
    perform rgs_refuse('a round with open bets is not finished');
  end if;
  return new;
end $$;

create or replace function round_draws_guard() returns trigger language plpgsql as $$
declare
  r record;
begin
  select state, jsonb_array_length(draw_plan) as first into r from rounds where round_id = new.round_id and coalesce(shoe_round_id, round_id) = round_id;
  if coalesce(r.state, '') not in ('DRAWING', 'DEALING', 'BONUS') then perform rgs_refuse('draws belong to a round that is being drawn'); end if;
  if r.state = 'BONUS' and new.idx < r.first then perform rgs_refuse('the first draws of this round are there already'); end if;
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
  if old.payout is null and new.payout is not null and coalesce(round_state, '') not in ('DRAWING', 'BONUS', 'DEALER') then perform rgs_refuse('payouts are fixed together with the result'); end if;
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
