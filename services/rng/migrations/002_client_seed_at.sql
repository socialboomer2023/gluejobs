-- When the client seed was set, from the service clock. It lets the audit check that no fair draw is dated before the client seed
-- existed. It is recorded, not hash-chained: a writer who can disable triggers can change it.
alter table rounds add column client_seed_at timestamptz;

-- Rounds that already have a client seed (from before this column existed) get the time of their commitment as the best known bound.
alter table rounds disable trigger rounds_guard;
update rounds set client_seed_at = created_at where client_seed is not null;
alter table rounds enable trigger rounds_guard;

alter table rounds add constraint rounds_client_seed_at_check check ((client_seed is null) = (client_seed_at is null));

-- The client seed and its time are frozen once set; they can only be set together, from null, while the round is COMMITTED.
create or replace function guard_round_update() returns trigger language plpgsql as $$
begin
  if (new.round_id, new.commitment, new.sealed_seed, new.created_at)
     is distinct from (old.round_id, old.commitment, old.sealed_seed, old.created_at) then
    raise exception 'a round commitment is immutable' using errcode = '55000';
  end if;
  if (new.client_seed, new.client_seed_at) is distinct from (old.client_seed, old.client_seed_at) then
    if old.client_seed is null and old.client_seed_at is null and new.client_seed is not null and new.client_seed_at is not null
       and old.state = 'COMMITTED' and new.state = 'COMMITTED'
       and (new.closed_at, new.revealed_seed, new.revealed_at) is not distinct from (old.closed_at, old.revealed_seed, old.revealed_at) then
      return new;
    end if;
    raise exception 'the client seed of a round is set once, while it is open' using errcode = '55000';
  end if;
  if old.state = 'COMMITTED' and new.state = 'CLOSED'
     and new.closed_at is not null and new.revealed_seed is null and new.revealed_at is null then
    return new;
  end if;
  if old.state = 'CLOSED' and new.state = 'REVEALED'
     and new.closed_at is not distinct from old.closed_at and new.revealed_seed is not null and new.revealed_at is not null then
    return new;
  end if;
  raise exception 'invalid round update (% -> %)', old.state, new.state using errcode = '55000';
end $$;

-- A round starts without a client seed: it can only be set by the one allowed update, after the commitment was published.
create function guard_round_insert() returns trigger language plpgsql as $$
begin
  if new.client_seed is not null or new.client_seed_at is not null then
    raise exception 'a round cannot be inserted with a client seed' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger rounds_insert_guard before insert on rounds for each row execute function guard_round_insert();
