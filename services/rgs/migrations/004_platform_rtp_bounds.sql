-- What every game of the platform must return at least and at most, whatever its own configuration says. One immutable row per version;
-- the highest is in force. A round names the version that it was opened under.
create table platform_rtp_bounds (
  version         int         primary key check (version > 0),
  rtp_floor_bps   int         not null check (rtp_floor_bps between 0 and 10000), -- in hundredths of a percent
  rtp_ceiling_bps int         not null check (rtp_ceiling_bps between 0 and 10000),
  loosened        boolean     not null, -- less strict than the version before, which had to be asked for
  created_by      text        not null,
  reason          text        not null,
  created_at      timestamptz not null,
  check (rtp_floor_bps < rtp_ceiling_bps)
);

-- PLACEHOLDERS. 85 % and 99 % come from no licence and no law. Set the values of your jurisdictions as version 2 before the first real
-- bet is taken (docs/runbooks/rgs-operations.md).
insert into platform_rtp_bounds values (1, 8500, 9900, false, 'migration', 'placeholder: replace it with the values of the jurisdiction', clock_timestamp());

create trigger platform_rtp_bounds_append_only before update or delete on platform_rtp_bounds for each row execute function rgs_append_only();
create trigger platform_rtp_bounds_no_truncate before truncate on platform_rtp_bounds for each statement execute function rgs_append_only();

-- Null only for rounds from before this column.
alter table rounds add column rtp_bounds_version int references platform_rtp_bounds (version);
create function rounds_rtp_bounds_guard() returns trigger language plpgsql as $$
begin
  if new.rtp_bounds_version is distinct from old.rtp_bounds_version then perform rgs_refuse('what a round is played with cannot change'); end if;
  return new;
end $$;
create trigger rounds_rtp_bounds_guard before update on rounds for each row execute function rounds_rtp_bounds_guard();
