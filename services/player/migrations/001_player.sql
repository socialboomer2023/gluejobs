create table players (
  id           uuid primary key,
  external_ref text unique,
  jurisdiction text not null,
  kyc_level    int  not null default 0 check (kyc_level >= 0),
  status       text not null default 'active' check (status in ('active', 'suspended', 'blocked', 'self_excluded')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table player_status_history (
  id          bigserial primary key,
  player_id   uuid not null references players (id),
  from_status text not null,
  to_status   text not null,
  reason      text not null,
  actor       text not null,
  created_at  timestamptz not null default now()
);
create index player_status_history_player_idx on player_status_history (player_id, id);
