-- When the authorization was granted by a full evaluation, at first or again later. Repeated questions extend `expires_at` only for
-- so long after that. Null in old rows: since `created_at`.
alter table authorizations         add column if not exists opened_at timestamptz;
alter table deposit_authorizations add column if not exists opened_at timestamptz;

create or replace function rules_freeze_verdict() returns trigger language plpgsql as $$
begin
  if to_jsonb(new) - '{opened_at,expires_at,released_at,release_reason}'::text[] is distinct from to_jsonb(old) - '{opened_at,expires_at,released_at,release_reason}'::text[] then
    raise exception 'a verdict in % is final', tg_table_name using errcode = '55000';
  end if;
  return new;
end $$;
