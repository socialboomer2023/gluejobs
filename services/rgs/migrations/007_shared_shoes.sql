-- Games without decisions whose rounds share a shoe. The shoe is drawn in a round of its own, which goes the way of every round without
-- decisions and takes no bets. Which rounds those are follows from what is there already: no `decision_ms`, and a shoe of their own.
-- All rounds that take bets go on with a shoe, so that its commitment is known before the first of them.

alter table rounds drop constraint rounds_interactive_check;
alter table rounds add constraint rounds_interactive_check check (
  num_nonnulls(decision_ms, stake_wait_ms) in (0, 2) and num_nonnulls(shoe_round_id, shoe_start) in (0, 2) and (decision_ms is null or shoe_round_id is not null));

alter table rounds drop constraint rounds_play_check;
alter table rounds add constraint rounds_play_check check (
  (decision_ms is not null or (num_nonnulls(dealt_at, played_at) = 0 and actions_count = 0 and state not in ('DEALING', 'PLAYING', 'DEALER')))
  and (shoe_round_id is not null or num_nonnulls(shoe_commitment, shoe_end, shoe_finished_at) = 0)
  and (shoe_round_id is null or (shoe_end is not null) = (state in ('RESOLVED', 'SETTLING', 'SETTLED')))
  and (decision_ms is null or (
    state <> 'DRAWING'
    and (dealt_at is not null) = (state in ('PLAYING', 'DEALER', 'RESOLVED', 'SETTLING', 'SETTLED'))
    and (played_at is not null) = (state in ('DEALER', 'RESOLVED', 'SETTLING', 'SETTLED'))
    and (dealt_at is null or shoe_commitment is not null)))
  and (decision_ms is not null or shoe_round_id is null or (
    mode = 'live'
    and (shoe_commitment is not null) = (shoe_round_id <> round_id or state in ('RESOLVED', 'SETTLING', 'SETTLED')))));

create function bets_shoe_guard() returns trigger language plpgsql as $$
begin
  if exists (select 1 from rounds where round_id = new.round_id and decision_ms is null and shoe_round_id = round_id) then perform rgs_refuse('a round that prepares a shoe takes no bets'); end if;
  return new;
end $$;
create trigger bets_shoe_guard before insert on bets for each row execute function bets_shoe_guard();
