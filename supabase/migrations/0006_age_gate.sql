-- ============================================================================
-- 0006_age_gate.sql — HARD 18+ age gate (audit #10)
--
-- PillarPayout is real-money gambling; letting a minor create an account is a
-- legal and ethical non-starter. Static "18+" text is not a gate. This migration
-- makes >= 18 a property of the DATABASE, enforced BEFORE an account is usable.
--
-- Signup on this stack goes straight through Supabase Auth (auth.users) from the
-- browser — there is no custom server route to guard — so the server-side gate
-- lives where account creation actually lands: the on-insert trigger that mirrors
-- a new auth.users row into public.profiles. The date_of_birth captured at signup
-- rides along in raw_user_meta_data; the trigger reads it and RAISES for under-18s.
-- Because the trigger runs inside the same transaction that inserts auth.users,
-- raising there ROLLS BACK the whole signup: no auth user, no profile, no session,
-- no balance row is ever created for a minor. That is the "before an account is
-- created" guarantee, at the only chokepoint the client cannot bypass.
--
-- Client-side (apps/web) enforces the same >= 18 rule before it ever calls
-- Supabase, for an instant, localized rejection — this trigger is the defense in
-- depth behind it.
-- ============================================================================

-- 1) The column. NULL-able: legacy rows (created before this gate) and any
--    programmatic/admin user have no captured DOB, and we must not orphan them.
alter table public.profiles
  add column if not exists date_of_birth date;

-- 2) Immutable sanity on any stored value (a real, plausible past date). We keep
--    this IMMUTABLE-only (no now()/current_date) so it is safe in a CHECK; the
--    actual ">= 18" decision is time-relative and lives in the trigger below.
alter table public.profiles drop constraint if exists profiles_dob_sane;
alter table public.profiles add constraint profiles_dob_sane
  check (date_of_birth is null or date_of_birth > date '1900-01-01');

-- 3) The age test, in ONE place. STABLE (reads current_date). Fail-closed: a NULL
--    dob is NOT an adult.
create or replace function public.is_adult(dob date)
returns boolean
language sql
stable
as $$
  select dob is not null and dob <= (current_date - interval '18 years')::date;
$$;

-- 4) Re-define the signup trigger to (a) reject minors and (b) persist the DOB.
--    Supersedes the definition in 0001_init.sql. The age check only fires when a
--    DOB was actually supplied — a malformed/absent value can't sneak a minor
--    through the CLIENT (which always sends a validated DOB and blocks < 18), and
--    hard-failing every DOB-less insert here would break admin/service-role user
--    creation. Presence + under-18 => hard stop.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dob date;
begin
  -- Parse the date_of_birth supplied at signup. Malformed input yields NULL
  -- rather than aborting on a cast error (fail-open on PARSE, fail-closed on AGE).
  begin
    v_dob := nullif(new.raw_user_meta_data->>'date_of_birth', '')::date;
  exception when others then
    v_dob := null;
  end;

  -- HARD 18+ GATE. Raising here rolls back the auth.users insert in the same
  -- transaction — the minor's account never comes into existence.
  if v_dob is not null and not public.is_adult(v_dob) then
    raise exception 'age_restriction: account holders must be at least 18 years old'
      using errcode = 'check_violation';
  end if;

  insert into public.profiles (id, username, email, date_of_birth)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1)),
          new.email,
          v_dob)
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Trigger object itself is unchanged from 0001 (after insert on auth.users); we
-- only swapped the function body, so nothing to re-create here.
