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
  updated_at  timestamptz not null default now(),
  -- Set when the wallet gave up on a reserve (EXPIRED/REJECTED) that the ledger had not confirmed. A late ledger post may
  -- still land, so the reaper keeps looking for it until a check made after this time finds nothing.
  reserve_unconfirmed_until timestamptz check (reserve_unconfirmed_until is null or state in ('EXPIRED', 'REJECTED')),
  -- When the reaper last looked, or when the wallet gave up on the row (never null once marked). The least recently checked
-- rows go first and newly marked rows join the back, so every unconfirmed row is re-checked within ceil(queue/limit) passes.
  reserve_checked_at        timestamptz
);
create index reservations_round_idx on reservations (round_id);
create index reservations_expiry_idx on reservations (expires_at) where state in ('PENDING', 'RESERVED');
create index reservations_unconfirmed_idx on reservations (reserve_checked_at nulls first, bet_id) where reserve_unconfirmed_until is not null;
