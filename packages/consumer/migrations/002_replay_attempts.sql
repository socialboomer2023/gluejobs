-- How often a replay of the dead letter has failed. Beyond a limit it is left out, so that rows which cannot succeed do not
-- keep newer ones from being replayed.
alter table dead_letters add column replay_attempts int not null default 0 check (replay_attempts >= 0);
drop index dead_letters_open_idx;
create index dead_letters_open_idx on dead_letters (consumer, created_at, id) where resolved_at is null;
-- For pruning processed_events: the mark of an event with an open dead letter must stay.
create index dead_letters_open_event_idx on dead_letters (consumer, event_id) where resolved_at is null;
