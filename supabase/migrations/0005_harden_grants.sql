-- ============================================================================
-- PillarPayout — 0005 HARDEN GRANTS (security lockdown, idempotent)
-- ----------------------------------------------------------------------------
-- Closes three anon/authenticated-exploitable holes found in the security audit
-- (.pp-research/harden-supabase-rls.md F1/F2/F3, backlog items #1/#2/#5). Every
-- statement is safe to re-run on the LIVE database:
--   • function REVOKE/GRANT are wrapped in to_regprocedure() guards (skip if the
--     function is absent) — no error if a prior migration was partially applied;
--   • RLS enable is idempotent; every policy is DROP IF EXISTS + CREATE.
--
-- Nothing here touches the provably-fair engine, balances math, or the
-- SECURITY DEFINER money functions' bodies — only WHO may CALL them and WHICH
-- columns a client session may write. All money paths already run through the
-- service_role admin client server-side, so these revokes break nothing
-- legitimate (verified against settle.js / referral / bonus / community routes).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) MONEY / BONUS / REFERRAL RPCs — revoke EXECUTE from every client role.
--    adjust_balance (0001:301 / redefined 0004:376) was NEVER revoked, unlike
--    the bonus fns (0004:412-435). The referral RPCs (0003_referral_fraud) were
--    also never revoked and take caller-controlled bonus/delay params.
--    (The bonus/wallet fns in 0004 are already locked — not re-touched here.)
-- ----------------------------------------------------------------------------
do $$
declare
  fn text;
  fns text[] := array[
    'public.adjust_balance(uuid, numeric, text, text)',
    'public.qualify_referral(uuid, numeric, interval)',
    'public.pay_referral(bigint)',
    'public.pay_due_referrals()'
  ];
begin
  foreach fn in array fns loop
    if to_regprocedure(fn) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', fn);
      execute format('grant  execute on function %s to service_role', fn);
    end if;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 2) profiles: a client MUST NOT set its own balance/role/bonus/etc.
--    RLS gates ROWS, never COLUMNS — the "update own non-money" policy (0001:335)
--    let an authenticated user UPDATE any column of their own row, including
--    balance/real_balance/role='admin'. Two defenses:
--      (a) column privileges — revoke UPDATE, re-grant only username;
--      (b) a BEFORE UPDATE trigger that rejects any change to a protected column
--          from a non-privileged (non service_role / non-owner) caller.
--    The SECURITY DEFINER money fns run as the owner (postgres) and the
--    game-server uses the service_role key, so both are allowed through (a) & (b).
-- ----------------------------------------------------------------------------

-- (a) Column-level privileges. service_role keeps its own grants (untouched here
--     and it is what the server writes with); authenticated may edit ONLY username.
revoke update on profiles from anon, authenticated;
grant  update (username) on profiles to authenticated;

-- Is the current writer a trusted backend (service_role key, direct SQL, or a
-- SECURITY DEFINER money function running as its owner)? Clients are anon /
-- authenticated; those must be blocked from the protected columns.
create or replace function _pp_is_privileged_writer()
returns boolean language plpgsql stable as $$
begin
  return current_user in
           ('service_role','postgres','supabase_admin','supabase_auth_admin')
     or coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '')
           = 'service_role';
exception when others then
  return current_user in
           ('service_role','postgres','supabase_admin','supabase_auth_admin');
end $$;

-- (b) Belt-and-braces trigger: reject client edits to any money / role / status
--     column even if column privileges are ever loosened.
create or replace function profiles_guard_protected_cols()
returns trigger language plpgsql as $$
begin
  if _pp_is_privileged_writer() then
    return new;                         -- backend / definer path: allowed
  end if;
  if new.balance                  is distinct from old.balance
  or new.real_balance             is distinct from old.real_balance
  or new.bonus_balance            is distinct from old.bonus_balance
  or new.real_bet_count           is distinct from old.real_bet_count
  or new.role                     is distinct from old.role
  or new.is_ambassador            is distinct from old.is_ambassador
  or new.is_verified              is distinct from old.is_verified
  or new.is_blocked               is distinct from old.is_blocked
  or new.referred_by              is distinct from old.referred_by
  or new.referral_code            is distinct from old.referral_code
  or new.bonus_multiplier         is distinct from old.bonus_multiplier
  or new.free_bet_credits         is distinct from old.free_bet_credits
  or new.total_insurance_premiums is distinct from old.total_insurance_premiums
  or new.total_insurance_payouts  is distinct from old.total_insurance_payouts
  or new.insurance_claims_count   is distinct from old.insurance_claims_count
  then
    raise exception
      'profiles: protected columns (balance/real_balance/bonus_balance/role/is_*/referral/insurance) can only be changed by the service role';
  end if;
  return new;
end $$;

drop trigger if exists trg_profiles_guard on profiles;
create trigger trg_profiles_guard
  before update on profiles
  for each row execute function profiles_guard_protected_cols();

-- ----------------------------------------------------------------------------
-- 3) RLS coverage — enable on every user-data / house table that was missing it.
--    Without RLS a public-schema table is fully readable AND writable by anon via
--    PostgREST. These were left uncovered by 0001; the server writes them all
--    through the service_role key (bypasses RLS), so enabling breaks nothing.
-- ----------------------------------------------------------------------------
alter table insurance_claims             enable row level security;
alter table tournament_prizes            enable row level security;
alter table community_goal_contributions enable row level security;
alter table admin_logs                   enable row level security;
alter table game_metrics                 enable row level security;
alter table business_metrics             enable row level security;

-- Owner-only reads (no write policy → clients cannot INSERT/UPDATE/DELETE).
drop policy if exists "insurance_claims: read own" on insurance_claims;
create policy "insurance_claims: read own" on insurance_claims
  for select using (auth.uid() = user_id);

drop policy if exists "tournament_prizes: read own" on tournament_prizes;
create policy "tournament_prizes: read own" on tournament_prizes
  for select using (auth.uid() = user_id);

-- Community contributions drive the PUBLIC participant / progress counters that
-- the /community screen reads with the anon key (lib/community.js attachCounts).
-- Keep read-all (matches community_goals / tournament_participants "read all"),
-- but with NO write policy the client can no longer forge contribution rows.
drop policy if exists "goal_contribs: read all" on community_goal_contributions;
create policy "goal_contribs: read all" on community_goal_contributions
  for select using (true);

-- admin_logs / game_metrics / business_metrics: house-internal. RLS enabled with
-- NO policy = deny every client read/write; only the service_role (bypasses RLS)
-- and the admin analytics route may touch them.

-- ============================================================================
-- After this migration: adjust_balance + referral RPCs are service_role-only;
-- a player can change nothing on their profile but username; every user-data
-- table has RLS with owner-only (or public-read, write-locked) policies.
-- ============================================================================
