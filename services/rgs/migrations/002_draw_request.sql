-- A draw that was made before betting had ended decides nothing: the round is voided with the reason `predrawn`.
alter table rounds drop constraint rounds_void_reason_check;
alter table rounds add constraint rounds_void_reason_check check (void_reason in ('draw_timeout', 'not_played', 'operator', 'predrawn'));

-- When an engine, having seen that there were no draws, began to ask for them. Draws found from then on can be its own.
alter table rounds add column draw_requested_at timestamptz;

create function rounds_draw_request_guard() returns trigger language plpgsql as $$
begin
  if new.draw_requested_at is distinct from old.draw_requested_at and (old.draw_requested_at is not null or new.draw_requested_at is null or new.state <> 'DRAWING') then
    perform rgs_refuse('the first request for the draws is recorded once, while the round is being drawn');
  end if;
  return new;
end $$;
create trigger rounds_draw_request_guard before update on rounds for each row execute function rounds_draw_request_guard();
