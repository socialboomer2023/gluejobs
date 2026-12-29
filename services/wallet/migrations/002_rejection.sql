-- Why the rules service refused a bet that was already recorded: {"message", "rule", "configVersion"}, for the answer to every later
-- retry. Null for a bet that was rejected for insufficient funds.
alter table reservations add column rejection jsonb;
