-- version: schema version of the payload. partition_key: orders the event in the broker; null means msg_key.
alter table outbox
  add column version       int  not null default 1 check (version > 0),
  add column partition_key text;
