-- For the activity endpoint: without it, a short window for a player with many entries scans the whole journal.
-- Measured with 400 000 entries, 50 000 of them of one player, one-day window: 21 ms and 8 973 buffers without, 1.7 ms and
-- 4 020 buffers with it. On a large live ledger, build it beforehand with `create index concurrently` under the same name.
create index if not exists journal_entries_currency_created_idx on journal_entries (currency, created_at);
