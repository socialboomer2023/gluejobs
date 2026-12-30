-- The exposure of a round is what its cap is compared with. The service has to change it, but may never set it below the worst case of
-- the bets that take part or still may: otherwise the cap could be got around. Only the direction that weakens the cap is checked, so
-- that placing a bet costs nothing more.
create function round_exposure_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if (new.round_id, new.currency) is distinct from (old.round_id, old.currency) then perform rgs_refuse('an exposure belongs to its round and currency'); end if;
    if new.liability >= old.liability then return new; end if;
  end if;
  if new.liability < (select coalesce(sum(max_payout), 0) from bets where round_id = new.round_id and currency = new.currency and state in ('PENDING', 'ACCEPTED', 'SETTLED', 'VOIDED')) then
    perform rgs_refuse('the exposure cannot be less than the worst case of the bets');
  end if;
  return new;
end $$;
create trigger round_exposure_guard before insert or update on round_exposure for each row execute function round_exposure_guard();
create trigger round_exposure_no_delete before delete on round_exposure for each row execute function rgs_append_only();
create trigger round_exposure_no_truncate before truncate on round_exposure for each statement execute function rgs_append_only();

-- What a player was told about a refused bet is written once, together with the refusal, and only refused bets have it.
create function bets_refusal_guard() returns trigger language plpgsql as $$
begin
  if new.refusal is distinct from old.refusal and not (old.refusal is null and old.state = 'PENDING' and new.state in ('REJECTED', 'CANCELLING')) then
    perform rgs_refuse('the refusal of a bet is written once');
  end if;
  if new.state in ('REJECTED', 'CANCELLING', 'CANCELLED') and new.refusal is null then perform rgs_refuse('a refused bet needs its refusal'); end if;
  return new;
end $$;
create trigger bets_refusal_guard before update on bets for each row execute function bets_refusal_guard();
