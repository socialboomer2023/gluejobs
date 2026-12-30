-- What clients are told, numbered per channel without gaps. The number is taken under the lock of the channel's row: whoever sees
-- event 41 can be sure that 40 is there, which a sequence for the whole table could not promise.
create table realtime_channels (
  channel  text   primary key,
  last_seq bigint not null
);
create table realtime_events (
  channel    text        not null,
  seq        bigint      not null,
  type       text        not null,
  payload    jsonb       not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (channel, seq)
);
create index realtime_events_created_idx on realtime_events (created_at);

-- Good for opening one socket within seconds.
create table realtime_tickets (
  ticket_hash text        primary key,
  session_id  uuid        not null references sessions (session_id) on delete cascade,
  expires_at  timestamptz not null
);
create index realtime_tickets_expiry_idx on realtime_tickets (expires_at);
