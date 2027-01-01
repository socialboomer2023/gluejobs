-- A round whose shoe was changed in the database cannot be dealt, and had no end: its stakes stayed reserved until they expired. Two people can
-- call it off now. The engine makes sure that the shoe is damaged indeed; what the database can tell by itself it asks for here.

alter table rounds drop constraint rounds_void_reason_check;
alter table rounds add constraint rounds_void_reason_check check (void_reason in ('draw_timeout', 'not_played', 'operator', 'predrawn', 'no_bets', 'shoe_damaged'));
create index operator_actions_target_idx on operator_actions (target);

-- As in 006, with the reason `shoe_damaged`.
create or replace function rounds_play_guard() returns trigger language plpgsql as $$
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
    if new.void_reason = 'shoe_damaged' then
      if coalesce(new.shoe_round_id, new.round_id) = new.round_id then perform rgs_refuse('the round goes on with no shoe of an earlier round'); end if;
      if old.state not in ('DRAWING', 'DEALING') then perform rgs_refuse('only a round that is being dealt can have a damaged shoe'); end if;
      if not exists (select 1 from operator_actions r join operator_actions c on c.target = r.target where r.target = new.round_id and r.action = 'damaged_shoe_reported' and c.action = 'damaged_shoe_confirmed' and lower(btrim(r.actor)) <> lower(btrim(c.actor))) then
        perform rgs_refuse('a damaged shoe takes two people');
      end if;
    elsif new.void_reason <> 'no_bets' and new.shoe_round_id <> new.round_id then perform rgs_refuse('the cards of this round exist already');
    end if;
  end if;
  return new;
end $$;
