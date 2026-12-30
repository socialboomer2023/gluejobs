-- Deposits. Run the service as a role that does not own the tables: an owner can switch the triggers off.
-- NOTHING of a card is stored here but its brand, its last four digits and its expiry. There is no column for more, on purpose.

create table deposits (
  deposit_id      uuid        primary key,
  player_id       text        not null,
  deposit_key     text        not null,
  request_hash    text        not null,
  currency        text        not null,
  currency_kind   text        not null check (currency_kind in ('real', 'sweeps', 'virtual')),
  amount          bigint      not null check (amount > 0),
  provider        text        not null,
  card_token      text        not null,
  card            jsonb       not null,
  state           text        not null check (state in ('CREATED', 'AUTHORIZING', 'AUTHORIZED', 'CREDITED', 'DECLINED', 'FAILED', 'EXPIRED', 'REFUNDED')),
  reason          text        check (reason ~ '^[a-z0-9_:]{1,80}$'),

  -- The charge. `charge_open`: the provider may have charged the card, or may still do so, without us knowing.
  charge_attempts int         not null default 0,
  last_charge_at  timestamptz,
  charge_open     boolean     not null default false,
  -- Set: no further attempt to charge is made; only what became of the earlier ones is of interest.
  charge_stopped  text,

  -- The credit in the ledger. `credit_denied`: no further attempt is made; the ledger says what became of the earlier ones.
  credit_attempts int         not null default 0,
  last_credit_at  timestamptz,
  credit_denied   text,

  refund_state    text        check (refund_state in ('REQUESTED', 'DEBITED', 'REVERSING', 'DONE', 'REFUSED')),
  refund_cause    text        check (refund_cause in ('credit_denied', 'late_charge', 'operator')),
  refund_request  text        unique,
  debit_attempts  int         not null default 0,
  last_debit_at   timestamptz,
  -- Look at the ledger once more: a credit whose attempt had no answer must not have landed after the refund.
  late_check_at   timestamptz,

  attempts        int         not null default 0, -- in a row without progress
  due_at          timestamptz,                    -- null: nothing left to do
  created_at      timestamptz not null,
  updated_at      timestamptz not null,
  unique (player_id, deposit_key),
  check ((refund_state is null) = (refund_cause is null)),
  check (state <> 'REFUNDED' or refund_state = 'DONE')
);
create index deposits_due_idx on deposits (due_at) where due_at is not null;
create index deposits_player_idx on deposits (player_id, created_at desc, deposit_id);

create table deposit_transitions (
  id         bigserial   primary key,
  deposit_id uuid        not null references deposits (deposit_id),
  from_state text,
  to_state   text        not null,
  reason     text,
  at         timestamptz not null
);
create index deposit_transitions_deposit_idx on deposit_transitions (deposit_id, id);

create function cashier_refuse() returns trigger language plpgsql as $$
begin
  raise exception 'cashier: % on % is not allowed', tg_op, tg_table_name using errcode = '55000';
end $$;
create trigger deposit_transitions_append_only before update or delete on deposit_transitions for each row execute function cashier_refuse();
create trigger deposit_transitions_no_truncate before truncate on deposit_transitions for each statement execute function cashier_refuse();
create trigger deposits_no_delete before delete on deposits for each row execute function cashier_refuse();

-- What was asked for never changes, and the state moves only along the arrows. In particular nothing leaves FAILED, DECLINED,
-- EXPIRED and REFUNDED, and CREDITED can only follow AUTHORIZED: the card has been charged.
create function deposits_guard() returns trigger language plpgsql as $$
begin
  if (new.deposit_id, new.player_id, new.deposit_key, new.request_hash, new.currency, new.currency_kind, new.amount, new.provider, new.card_token, new.created_at)
     is distinct from (old.deposit_id, old.player_id, old.deposit_key, old.request_hash, old.currency, old.currency_kind, old.amount, old.provider, old.card_token, old.created_at) then
    raise exception 'cashier: a deposit cannot be changed' using errcode = '55000';
  end if;
  if new.state <> old.state then
    if (old.state || '>' || new.state) not in ('CREATED>AUTHORIZING', 'CREATED>DECLINED', 'CREATED>EXPIRED', 'AUTHORIZING>AUTHORIZED', 'AUTHORIZING>DECLINED', 'AUTHORIZING>EXPIRED',
                                              'AUTHORIZED>CREDITED', 'AUTHORIZED>FAILED', 'CREDITED>REFUNDED') then
      raise exception 'cashier: % cannot become %', old.state, new.state using errcode = '55000';
    end if;
    insert into deposit_transitions (deposit_id, from_state, to_state, reason, at) values (new.deposit_id, old.state, new.state, new.reason, new.updated_at);
  end if;
  return new;
end $$;
create trigger deposits_guard before update on deposits for each row execute function deposits_guard();
create function deposits_first_transition() returns trigger language plpgsql as $$
begin
  if new.state <> 'CREATED' then raise exception 'cashier: a deposit begins as CREATED' using errcode = '55000'; end if;
  insert into deposit_transitions (deposit_id, from_state, to_state, reason, at) values (new.deposit_id, null, new.state, null, new.created_at);
  return null;
end $$;
create trigger deposits_first_transition after insert on deposits for each row execute function deposits_first_transition();

-- Notifications of a provider that have been received. Each counts once.
create table webhook_events (
  provider    text        not null,
  event_id    text        not null,
  received_at timestamptz not null,
  primary key (provider, event_id)
);

-- ---- The sandbox: a payment provider that exists only here and accepts only published test cards ----

create table sandbox_cards (
  token      text        primary key,
  player_id  text        not null,
  brand      text        not null,
  last4      text        not null check (last4 ~ '^[0-9]{4}$'),
  exp_month  int         not null check (exp_month between 1 and 12),
  exp_year   int         not null check (exp_year between 2000 and 2100),
  -- What a charge of this test card does.
  behaviour  text        not null check (behaviour in ('approve', 'processing', 'card_declined', 'insufficient_funds', 'expired_card')),
  created_at timestamptz not null
);
create table sandbox_charges (
  charge_key   text        primary key,
  charge_ref   text        not null unique,
  token        text        not null references sandbox_cards (token),
  amount       bigint      not null check (amount > 0),
  currency     text        not null,
  decline_code text,
  succeeds_at  timestamptz,
  created_at   timestamptz not null
);
create table sandbox_refunds (
  refund_key text        primary key,
  charge_ref text        not null unique references sandbox_charges (charge_ref),
  amount     bigint      not null check (amount > 0),
  created_at timestamptz not null
);
