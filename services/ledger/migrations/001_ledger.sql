-- DEPLOYMENT NOTE: the service must connect as a non-owner DB role that holds only SELECT/INSERT (and UPDATE on
-- balances and chain_heads), and NOT TRIGGER or TRUNCATE. Table owners and superusers can disable the triggers
-- below, so they are a guard against bugs, not against a privileged attacker; `audit` (hash chain anchored to
-- chain_heads, rebuilt balances) is the detective control for that case.

-- Append-only double-entry ledger. Entries are single-currency; each currency has its own hash chain.

create table accounts (
  id             text    not null,
  currency       text    not null,
  allow_negative boolean not null,
  created_at     timestamptz not null default now(),
  primary key (id, currency)
);

create table journal_entries (
  seq             bigserial primary key,
  id              uuid        not null unique,
  client          text        not null,
  idempotency_key text        not null,
  request_hash    text        not null,
  kind            text        not null,
  ref             text,
  currency        text        not null,
  prev_hash       text        not null,
  hash            text        not null,
  created_at      timestamptz not null,
  unique (client, idempotency_key)
);
create index journal_entries_currency_seq_idx on journal_entries (currency, seq);
create index journal_entries_ref_idx on journal_entries (ref);

create table postings (
  id         bigserial primary key,
  entry_seq  bigint not null references journal_entries (seq),
  account_id text   not null,
  currency   text   not null,
  amount     bigint not null check (amount <> 0),
  foreign key (account_id, currency) references accounts (id, currency)
);
create index postings_entry_idx on postings (entry_seq);
create index postings_account_idx on postings (account_id, currency);

-- Derived cache of per-account balances; rebuildable from postings and audited against them.
create table balances (
  account_id text   not null,
  currency   text   not null,
  balance    bigint not null,
  allow_negative boolean not null,
  primary key (account_id, currency),
  check (allow_negative or balance >= 0)
);

-- One row per currency; locking it serialises postings within a currency and keeps the hash chain linear.
create table chain_heads (
  currency  text primary key,
  last_hash text   not null,
  last_seq  bigint not null
);

-- Defence in depth: the service validates too, but the database refuses unbalanced entries and postings whose currency differs from their entry.
create function check_entry_balanced() returns trigger language plpgsql as $$
begin
  if exists (
    select 1 from postings p join journal_entries j on j.seq = p.entry_seq
    where p.entry_seq = new.entry_seq
    group by p.entry_seq, j.currency
    having sum(p.amount) <> 0 or count(distinct p.currency) <> 1 or min(p.currency) <> j.currency
  ) then
    raise exception 'unbalanced or mixed-currency journal entry %', new.entry_seq using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger postings_balanced
  after insert on postings
  deferrable initially deferred
  for each row execute function check_entry_balanced();

create function forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'ledger is append-only (% on %)', tg_op, tg_table_name using errcode = '55000';
end $$;

create trigger journal_entries_immutable before update or delete on journal_entries
  for each row execute function forbid_mutation();
create trigger postings_immutable before update or delete on postings
  for each row execute function forbid_mutation();
create trigger journal_entries_no_truncate before truncate on journal_entries
  for each statement execute function forbid_mutation();
create trigger postings_no_truncate before truncate on postings
  for each statement execute function forbid_mutation();
