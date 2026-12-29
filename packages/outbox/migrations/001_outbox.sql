create table outbox (
  id           bigserial primary key,
  topic        text        not null,
  msg_key      text        not null,
  payload      jsonb       not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_unpublished_idx on outbox (id) where published_at is null;
