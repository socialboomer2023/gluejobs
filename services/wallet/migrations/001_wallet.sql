create table currencies (
  code             text primary key,
  kind             text    not null check (kind in ('real', 'sweeps', 'virtual')),
  exponent         int     not null check (exponent between 0 and 8),
  cashout_allowed  boolean not null,
  active           boolean not null default true
);

-- Example currencies; production currency configuration is managed through the rules/admin work in a later plan.
insert into currencies (code, kind, exponent, cashout_allowed) values
  ('USD', 'real',    2, true),
  ('SC',  'sweeps',  2, true),
  ('GC',  'virtual', 2, false);

create table reservations (
  bet_id      text primary key,
  round_id    text   not null,
  player_id   text   not null,
  currency    text   not null references currencies (code),
  amount      bigint not null check (amount > 0),
  state       text   not null check (state in ('PENDING', 'RESERVED', 'SETTLED', 'REFUNDED', 'EXPIRED', 'REJECTED')),
  payout      bigint check (payout >= 0),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index reservations_round_idx on reservations (round_id);
create index reservations_expiry_idx on reservations (expires_at) where state in ('PENDING', 'RESERVED');
