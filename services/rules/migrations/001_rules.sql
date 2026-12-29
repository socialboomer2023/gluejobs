-- DEPLOYMENT NOTE: the service must connect as a role that does not own these tables and has neither TRIGGER nor TRUNCATE. Owners
-- and superusers can disable the triggers below: they guard against bugs and careless statements, not against a privileged attacker.

create function rules_forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only (%)', tg_table_name, tg_op using errcode = '55000';
end $$;

-- ---- service state ----

-- One row for all instances. While serving is false, every check is refused. A new installation starts closed: its counters are
-- empty until the events have been read and compared with the ledger (openForService).
create table service_state (
  id         boolean     primary key default true check (id),
  serving    boolean     not null,
  -- Raised by every rebuild, so that an opening which began before it cannot end it.
  generation bigint      not null default 0,
  reason     text        not null,
  changed_at timestamptz not null default now()
);
insert into service_state (serving, reason) values (false, 'new installation');

-- ---- configuration ----

create table rule_configs (
  id             bigserial   primary key,
  scope          text        not null check (scope in ('global', 'jurisdiction', 'currency', 'game', 'player')),
  scope_key      text        not null check ((scope = 'global') = (scope_key = '*')),
  version        int         not null check (version > 0),
  rules          jsonb       not null,
  request_hash   text        not null,
  effective_from timestamptz not null,
  created_by     text        not null,
  created_at     timestamptz not null default now(),
  unique (scope, scope_key, version)
);
create index rule_configs_effective_idx on rule_configs (scope, scope_key, effective_from desc, version desc);

-- ---- players ----

-- Built from player events. The *_seq columns hold the outbox number of the event the values came from: an older event that is
-- replayed later must not undo a newer one. jurisdiction is null until player.created has been seen; such a player is refused.
create table player_eligibility (
  player_id           text        primary key,
  jurisdiction        text,
  kyc_level           int         not null default 0,
  kyc_seq             bigint      not null default 0,
  status              text        not null default 'active' check (status in ('active', 'suspended', 'blocked', 'self_excluded')),
  self_excluded_until timestamptz,
  status_seq          bigint      not null default 0,
  updated_at          timestamptz not null default now()
);

-- The row whose lock serialises checks, ledger events and limit changes of one player in one currency. Never deleted: it is also
-- the list of what has to be reconciled.
create table player_state (
  player_id text not null,
  currency  text not null,
  primary key (player_id, currency)
);

-- ---- counters, derived from ledger events ----

create table player_counters (
  player_id    text        not null,
  currency     text        not null,
  -- 15 minutes, aligned to UTC. Periods are sums of buckets, whatever the offset of the jurisdiction.
  bucket_start timestamptz not null check (extract(epoch from bucket_start)::bigint % 900 = 0),
  -- By the time of the entry, exactly as the ledger's activity endpoint counts: for reconciliation.
  staked       numeric     not null default 0,
  refunded     numeric     not null default 0,
  paid_out     numeric     not null default 0,
  deposited    numeric     not null default 0,
  -- Returned stakes, by the time of the STAKE. Limits use this, so that a refund never adds to the allowance of a later period.
  returned     numeric     not null default 0,
  entries      int         not null default 0,
  wagered      numeric     generated always as (staked - returned) stored,
  net_loss     numeric     generated always as (staked - returned - paid_out) stored,
  primary key (player_id, currency, bucket_start)
);

-- Every counted ledger entry. Makes the effect idempotent per entry, also if one entry arrives under two event ids, and finds the
-- stake that a refund belongs to, in whichever order the two arrive.
create table applied_entries (
  client          text        not null,
  idempotency_key text        not null,
  player_id       text        not null,
  entry_id        uuid        not null,
  kind            text        not null,
  currency        text        not null,
  -- Zero for other kinds of entries.
  staked          numeric     not null,
  refunded        numeric     not null default 0,
  created_at      timestamptz not null,
  primary key (client, idempotency_key, player_id)
);

-- ---- limits of the player ----

create table player_limits (
  player_id   text        not null,
  currency    text        not null,
  limit_kind  text        not null check (limit_kind in ('deposit', 'wager', 'loss')),
  period_kind text        not null check (period_kind in ('day', 'week', 'month')),
  amount      bigint      not null check (amount >= 0),
  updated_at  timestamptz not null,
  primary key (player_id, currency, limit_kind, period_kind)
);

-- At most one raise waits per limit. amount null: the limit is to be removed.
create table pending_limit_changes (
  player_id      text        not null,
  currency       text        not null,
  limit_kind     text        not null check (limit_kind in ('deposit', 'wager', 'loss')),
  period_kind    text        not null check (period_kind in ('day', 'week', 'month')),
  amount         bigint      check (amount >= 0),
  actor          text        not null,
  reason         text        not null,
  config_version text        not null,
  requested_at   timestamptz not null,
  apply_after    timestamptz not null check (apply_after >= requested_at),
  primary key (player_id, currency, limit_kind, period_kind)
);
create index pending_limit_changes_due_idx on pending_limit_changes (apply_after);

create table limit_changes (
  id             bigserial   primary key,
  player_id      text        not null,
  currency       text        not null,
  limit_kind     text        not null,
  period_kind    text        not null,
  change         text        not null check (change in ('lowered', 'raise_requested', 'raise_applied', 'raise_cancelled')),
  from_amount    bigint,
  to_amount      bigint,
  effective_at   timestamptz not null,
  actor          text        not null,
  reason         text        not null,
  config_version text        not null,
  created_at     timestamptz not null
);
create index limit_changes_player_idx on limit_changes (player_id, id);

-- ---- checks ----

create table authorizations (
  bet_id            text        primary key,
  request_hash      text        not null,
  player_id         text        not null,
  currency          text        not null,
  amount            bigint      not null check (amount > 0),
  verdict           text        not null check (verdict in ('allow', 'deny')),
  rule              text        check ((verdict = 'deny') = (rule is not null)),
  reason            text        check ((verdict = 'deny') = (reason is not null)),
  config_version    text        not null,
  reality_check_due boolean     not null,
  ttl_ms            bigint      not null,
  created_at        timestamptz not null,
  -- When the sweeper first asks the ledger about it. An open authorization counts until released_at is set.
  expires_at        timestamptz not null,
  released_at       timestamptz,
  -- posted: the ledger event has been counted. expired: the ledger had no entry when the time was up.
  release_reason    text        check (release_reason in ('posted', 'expired')),
  check ((released_at is null) = (release_reason is null))
);
create index authorizations_open_idx on authorizations (player_id, currency) where verdict = 'allow' and released_at is null;
create index authorizations_expiry_idx on authorizations (expires_at) where verdict = 'allow' and released_at is null;

create table deposit_authorizations (like authorizations including all);
alter table deposit_authorizations rename column bet_id to deposit_id;

-- A verdict must never change, or a retry would get another answer than the first call.
create function rules_freeze_verdict() returns trigger language plpgsql as $$
begin
  if to_jsonb(new) - '{expires_at,released_at,release_reason}'::text[] is distinct from to_jsonb(old) - '{expires_at,released_at,release_reason}'::text[] then
    raise exception 'a verdict in % is final', tg_table_name using errcode = '55000';
  end if;
  return new;
end $$;

create table decisions (
  id             bigserial   primary key,
  kind           text        not null check (kind in ('bet', 'deposit')),
  subject_id     text        not null,
  player_id      text        not null,
  currency       text        not null,
  amount         bigint      not null,
  verdict        text        not null check (verdict in ('allow', 'deny')),
  rule           text,
  config_version text        not null,
  -- What the decision was based on: status, counters, limits. Ids and numbers only.
  inputs         jsonb       not null,
  created_at     timestamptz not null,
  unique (kind, subject_id)
);
create index decisions_player_idx on decisions (player_id, id);

-- ---- sessions ----

create table sessions (
  id            uuid        primary key,
  player_id     text        not null,
  started_at    timestamptz not null,
  -- Start of the play time that counts: that of an earlier session if the break since then was too short.
  counted_from  timestamptz not null,
  last_seen_at  timestamptz not null,
  reality_check_acked_at timestamptz,
  ended_at      timestamptz,
  end_reason    text        check (end_reason in ('player', 'idle')),
  check ((ended_at is null) = (end_reason is null))
);
create unique index sessions_one_active_idx on sessions (player_id) where ended_at is null;
create index sessions_player_idx on sessions (player_id, last_seen_at desc);

-- ---- reconciliation ----

create table reconciliation_findings (
  id           bigserial   primary key,
  player_id    text        not null,
  currency     text        not null,
  from_at      timestamptz not null,
  to_at        timestamptz not null,
  -- {"staked": {"counter": "1", "ledger": "2"}}: only what differs.
  differences  jsonb       not null,
  created_at   timestamptz not null default now()
);
create index reconciliation_findings_player_idx on reconciliation_findings (player_id, id);

-- ---- protection of the audit trail ----

do $$
declare t text;
begin
  foreach t in array array['rule_configs', 'limit_changes', 'decisions', 'reconciliation_findings'] loop
    execute format('create trigger %I before update or delete on %I for each row execute function rules_forbid_mutation()', t || '_immutable', t);
    execute format('create trigger %I before truncate on %I for each statement execute function rules_forbid_mutation()', t || '_no_truncate', t);
  end loop;
  foreach t in array array['authorizations', 'deposit_authorizations'] loop
    execute format('create trigger %I before update on %I for each row execute function rules_freeze_verdict()', t || '_final', t);
    execute format('create trigger %I before delete on %I for each row execute function rules_forbid_mutation()', t || '_no_delete', t);
    execute format('create trigger %I before truncate on %I for each statement execute function rules_forbid_mutation()', t || '_no_truncate', t);
  end loop;
end $$;
