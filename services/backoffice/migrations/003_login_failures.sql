-- What anybody can cause without a login must not fill the audit trail, which is for ever: beyond some entries an hour it is counted
-- here, and only the sum goes into the trail.
create table admin_login_failures (
  hour     timestamptz not null,
  subject  text        not null, -- an operator, or 'unknown' for all names that nobody has
  attempts bigint      not null,
  entries  int         not null, -- those of them that are in the trail one by one
  primary key (hour, subject)
);
