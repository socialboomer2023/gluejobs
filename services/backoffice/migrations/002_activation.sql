-- Operators set up their own login: nobody else learns the password or the second factor. Until then the account has neither.

alter table admins alter column password_hash drop not null;
alter table admins
  add column activation_hash        text,        -- of the two halves of the code together
  add column activation_expires_at  timestamptz,
  add column activation_totp_sealed text,        -- shown while the login is being set up, and not in use before that is done
  add constraint admins_login_check check (password_hash is not null or activation_hash is not null),
  add constraint admins_activation_check check ((activation_hash is null) = (activation_expires_at is null) and (activation_totp_sealed is null or activation_hash is not null));

-- The hash of the half of the code that whoever asked for a change has been given. The other half goes to whoever approves it.
alter table requests add column activation_first text;
create trigger requests_activation_guard before update on requests for each row when (new.activation_first is distinct from old.activation_first) execute function backoffice_refuse();
