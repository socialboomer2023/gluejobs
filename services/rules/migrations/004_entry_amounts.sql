-- What an entry paid out or deposited, so that a counter that was moved to another quarter of an hour can be found. Null for entries
-- that were counted before: what they paid is only in the ledger. Such an entry keeps the service from being opened until the
-- counters have been rebuilt. There is no default, so that an instance of the old version does not write a wrong zero.
alter table applied_entries
  add column if not exists paid_out  numeric,
  add column if not exists deposited numeric;
