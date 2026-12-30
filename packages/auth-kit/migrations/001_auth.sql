-- Failed attempts by what was tried (an account name, an address), whether or not it exists. Keys are hashes.
create table auth_throttle (
  scope         text        not null check (scope ~ '^[a-z_]{1,40}$'),
  key_hash      text        not null check (key_hash ~ '^[0-9a-f]{64}$'),
  failures      int         not null check (failures >= 0),
  last_at       timestamptz not null,
  blocked_until timestamptz,
  primary key (scope, key_hash)
);
create index auth_throttle_last_idx on auth_throttle (last_at);
