create table players (
  id           uuid primary key,
  external_ref text unique,
  jurisdiction text not null,
  kyc_level    int  not null default 0 check (kyc_level between 0 and 5),
  status       text not null default 'active' check (status in ('active', 'suspended', 'blocked', 'self_excluded')),
  self_excluded_until timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table player_status_history (
  id          bigserial primary key,
  player_id   uuid not null references players (id),
  from_status text not null check (from_status in ('active', 'suspended', 'blocked', 'self_excluded')),
  to_status   text not null check (to_status in ('active', 'suspended', 'blocked', 'self_excluded')),
  reason      text not null,
  actor       text not null,
  created_at  timestamptz not null default now()
);
create index player_status_history_player_idx on player_status_history (player_id, id);

-- Status history is an append-only audit trail.
create function player_status_history_forbid_mutation() returns trigger as $$
begin
  raise exception 'player_status_history is append-only' using errcode = '55000';
end;
$$ language plpgsql;

create trigger player_status_history_append_only
  before update or delete on player_status_history
  for each row execute function player_status_history_forbid_mutation();
