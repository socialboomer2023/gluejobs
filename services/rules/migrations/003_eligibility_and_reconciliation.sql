-- The KYC level is unknown until its event has arrived. It was 0 before, which refused, for good, a bet that came between
-- the registration and the level.
alter table player_eligibility
  alter column kyc_level drop not null,
  alter column kyc_level drop default,
  -- When the event happened, beside its number: after a restore of the player database the numbers can begin again.
  add column kyc_at    timestamptz,
  add column status_at timestamptz;
update player_eligibility set kyc_level = null where kyc_seq = 0;

-- Reconciliation reads the counted entries of one player.
create index applied_entries_player_idx on applied_entries (player_id, currency, created_at);
