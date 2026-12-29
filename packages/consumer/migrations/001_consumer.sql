-- One row per event a consumer has applied, written in the same transaction as the effect. Prune only rows older than anything
-- that can still be delivered or replayed (docs/runbooks/transport-operations.md).
create table processed_events (
  consumer     text        not null,
  event_id     text        not null,
  -- Of type, version, key, time and payload: the same id with other content is a fault, not a duplicate.
  fingerprint  text        not null,
  processed_at timestamptz not null default now(),
  primary key (consumer, event_id)
);
create index processed_events_age_idx on processed_events (consumer, processed_at);

-- Messages a consumer could not apply. Nothing deletes them; resolved_at is set by a replay or by an operator.
create table dead_letters (
  id          bigserial   primary key,
  consumer    text        not null,
  topic       text        not null,
  partition   int         not null,
  "offset"    bigint      not null,
  key         text,
  event_id    text,
  reason      text        not null check (reason in ('malformed', 'unknown_event', 'invalid_payload', 'id_conflict', 'handler_failed')),
  -- bytea, not text or jsonb: a message can hold bytes that neither can store, and it must be storable whatever it holds.
  raw         bytea,
  raw_hash    text        not null,
  error       text        not null,
  attempts    int         not null,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  -- The same message delivered again (crash before the offset commit) adds no second row. The hash is part of the key because
  -- a topic that was created anew reuses offsets.
  unique (consumer, topic, partition, "offset", raw_hash)
);
create index dead_letters_open_idx on dead_letters (consumer, id) where resolved_at is null;
