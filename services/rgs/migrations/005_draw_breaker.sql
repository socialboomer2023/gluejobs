-- A table whose rounds are voided one after the other because they cannot be drawn takes bets only to give them back. After some of
-- them in a row it opens no more, until a draw that no player has a part in succeeds.
alter table tables add column draw_failures int not null default 0 check (draw_failures >= 0);
alter table tables add column paused_at timestamptz;
alter table tables add column next_probe_at timestamptz;
alter table tables add constraint tables_paused_check check ((paused_at is null) = (next_probe_at is null));
create index tables_paused_idx on tables (next_probe_at) where paused_at is not null;

comment on column rounds.bets_count is 'Bets that take part or still may: what maxBetsPerRound limits. Refused bets have given their place back.';
