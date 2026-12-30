-- Operators and what they do. Run the service as a role that does not own the tables: an owner can switch the triggers off.

create function backoffice_refuse() returns trigger language plpgsql as $$
begin
  raise exception 'backoffice: % on % is not allowed', tg_op, tg_table_name using errcode = '55000';
end $$;

-- ---- roles are data ----

create table roles (
  role text primary key check (role ~ '^[a-z_]{1,40}$'),
  rank int  not null check (rank > 0) -- nobody can give a role that ranks above their own
);
create table role_permissions (
  role       text not null references roles (role),
  permission text not null check (permission ~ '^[a-z]+\.[a-z_]+$'),
  primary key (role, permission)
);
insert into roles (role, rank) values ('superadmin', 100), ('finance', 50), ('risk', 50), ('support', 30), ('viewer', 10);
insert into role_permissions (role, permission) values
  ('superadmin', 'admin.read'), ('superadmin', 'admin.manage'), ('superadmin', 'admin.approve'), ('superadmin', 'audit.read'), ('superadmin', 'player.read'), ('superadmin', 'request.read'),
  ('finance', 'player.read'), ('finance', 'request.read'), ('finance', 'adjustment.create'), ('finance', 'adjustment.approve'), ('finance', 'refund.create'), ('finance', 'refund.approve'),
  ('risk', 'player.read'), ('risk', 'request.read'), ('risk', 'player.block'), ('risk', 'audit.read'),
  ('support', 'player.read'), ('support', 'player.block'), ('support', 'player.limits'),
  ('viewer', 'player.read'), ('viewer', 'request.read');

-- ---- operators ----

create table admins (
  admin_id             uuid        primary key,
  username             text        not null,
  username_key         text        not null unique,
  password_hash        text        not null,
  status               text        not null check (status in ('active', 'disabled')),
  must_change_password boolean     not null,
  totp_sealed          text,       -- the secret for one-time codes, sealed with a key that is not in the database
  totp_last_step       bigint,     -- each code works once
  created_by           text        not null,
  created_at           timestamptz not null,
  last_login_at        timestamptz
);
create trigger admins_no_delete before delete on admins for each row execute function backoffice_refuse();
create table admin_roles (
  admin_id uuid not null references admins (admin_id),
  role     text not null references roles (role),
  primary key (admin_id, role)
);
create table admin_sessions (
  session_id        uuid        primary key,
  admin_id          uuid        not null references admins (admin_id),
  token_id          text        not null, -- of the only token that is good at the moment
  previous_token_id text,                 -- good for some seconds more, for requests on their way
  rotated_at        timestamptz not null,
  created_at        timestamptz not null,
  last_used_at      timestamptz not null,
  expires_at        timestamptz not null,
  revoked_at        timestamptz,
  revoke_reason     text,
  address           text        not null
);
create index admin_sessions_admin_idx on admin_sessions (admin_id) where revoked_at is null;

-- ---- the audit trail: one chain ----

create table admin_audit (
  seq         bigint      primary key,
  at          timestamptz not null,
  actor_id    text,                 -- null: nobody who is known, as with a failed login
  actor_name  text        not null,
  action      text        not null check (action ~ '^[a-z_]{1,60}$'),
  target_type text,
  target_id   text,
  address     text,
  request_id  text,
  before      jsonb,
  after       jsonb,
  detail      jsonb       not null,
  prev_hash   text        not null,
  hash        text        not null
);
create index admin_audit_target_idx on admin_audit (target_id, seq);
create index admin_audit_actor_idx on admin_audit (actor_id, seq);
create table admin_audit_head (
  single    boolean primary key default true check (single),
  last_seq  bigint  not null,
  last_hash text    not null
);
insert into admin_audit_head (last_seq, last_hash) values (0, repeat('0', 64));
create trigger admin_audit_append_only before update or delete on admin_audit for each row execute function backoffice_refuse();
create trigger admin_audit_no_truncate before truncate on admin_audit for each statement execute function backoffice_refuse();

-- ---- requests that a second person decides ----

create table requests (
  request_id      uuid        primary key,
  kind            text        not null check (kind in ('adjustment', 'deposit_refund', 'admin_change')),
  payload         jsonb       not null,
  state           text        not null check (state in ('PENDING', 'APPROVED', 'EXECUTED', 'FAILED', 'REJECTED', 'EXPIRED')),
  created_by      uuid        not null references admins (admin_id),
  idempotency_key text        not null,
  request_hash    text        not null,
  note            text        not null,
  -- Money, for the kinds that move some.
  player_id       text,
  currency        text,
  amount          bigint      check (amount > 0),
  direction       text        check (direction in ('credit', 'debit')),
  reason_code     text,
  override_reason text,
  auto_approved   boolean     not null default false,
  self_approved   boolean     not null default false,
  decided_by      uuid        references admins (admin_id),
  decided_at      timestamptz,
  decision_note   text,
  failure         text,
  attempts        int         not null default 0,
  last_attempt_at timestamptz,
  due_at          timestamptz, -- approved, and not finished
  expires_at      timestamptz not null,
  created_at      timestamptz not null,
  updated_at      timestamptz not null,
  unique (created_by, idempotency_key),
  check (kind <> 'adjustment' or (player_id is not null and currency is not null and amount is not null and direction is not null and reason_code is not null)),
  -- Whoever approves is somebody else, or it is marked.
  check (decided_by is null or decided_by <> created_by or self_approved or auto_approved or state = 'REJECTED'),
  check (state not in ('APPROVED', 'EXECUTED') or decided_by is not null)
);
create index requests_due_idx on requests (due_at) where due_at is not null;
create index requests_state_idx on requests (state, created_at desc);
create index requests_player_idx on requests (player_id, created_at desc);
create index requests_cap_idx on requests (created_by, currency, created_at);

create table request_transitions (
  id         bigserial   primary key,
  request_id uuid        not null references requests (request_id),
  from_state text,
  to_state   text        not null,
  at         timestamptz not null
);
create trigger request_transitions_append_only before update or delete on request_transitions for each row execute function backoffice_refuse();
create trigger requests_no_delete before delete on requests for each row execute function backoffice_refuse();

create function requests_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.state <> 'PENDING' then raise exception 'backoffice: a request begins as PENDING' using errcode = '55000'; end if;
    insert into request_transitions (request_id, from_state, to_state, at) values (new.request_id, null, new.state, new.created_at);
    return null;
  end if;
  if (new.request_id, new.kind, new.payload, new.created_by, new.idempotency_key, new.request_hash, new.note, new.player_id, new.currency, new.amount, new.direction, new.reason_code, new.override_reason, new.created_at)
     is distinct from (old.request_id, old.kind, old.payload, old.created_by, old.idempotency_key, old.request_hash, old.note, old.player_id, old.currency, old.amount, old.direction, old.reason_code, old.override_reason, old.created_at) then
    raise exception 'backoffice: a request cannot be changed' using errcode = '55000';
  end if;
  if new.state <> old.state then
    if (old.state || '>' || new.state) not in ('PENDING>APPROVED', 'PENDING>REJECTED', 'PENDING>EXPIRED', 'APPROVED>EXECUTED', 'APPROVED>FAILED') then
      raise exception 'backoffice: % cannot become %', old.state, new.state using errcode = '55000';
    end if;
    insert into request_transitions (request_id, from_state, to_state, at) values (new.request_id, old.state, new.state, new.updated_at);
  elsif old.decided_by is distinct from new.decided_by then
    raise exception 'backoffice: a decision cannot be changed' using errcode = '55000';
  end if;
  return null;
end $$;
create trigger requests_guard after insert or update on requests for each row execute function requests_guard();
