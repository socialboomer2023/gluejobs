-- Accounts of players. The player itself belongs to the player service; `player_id` is empty between the two steps of a registration.
create table accounts (
  account_id          uuid        primary key,
  username            text        not null,
  username_key        text        not null unique,
  email               text        not null,
  email_key           text        not null unique,
  password_hash       text        not null,
  password_changed_at timestamptz not null,
  jurisdiction        text        not null,
  age_confirmed_at    timestamptz not null,
  player_id           text        unique,
  created_at          timestamptz not null,
  last_login_at       timestamptz
);

create table sessions (
  session_id    uuid        primary key,
  account_id    uuid        not null references accounts (account_id),
  created_at    timestamptz not null,
  last_used_at  timestamptz not null,
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  revoke_reason text,
  device        text        not null, -- what the browser says it is, clipped
  address_key   text        not null, -- a pseudonym, see addressKey
  check ((revoked_at is null) = (revoke_reason is null))
);
create index sessions_account_idx on sessions (account_id, created_at desc) where revoked_at is null;
create index sessions_expiry_idx on sessions (expires_at);

-- Each is good for one use. A used one is kept, because its second use shows that somebody has a copy.
create table refresh_tokens (
  token_hash text        primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  session_id uuid        not null references sessions (session_id) on delete cascade,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  used_at    timestamptz
);
create index refresh_tokens_session_idx on refresh_tokens (session_id);
