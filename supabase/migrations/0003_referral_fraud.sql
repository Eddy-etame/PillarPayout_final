-- ============================================================================
-- PillarPayout — Referral anti-abuse + fraud guards
--
-- Adds the storage + server-side money pipeline the referral programme needs to
-- be abuse-resistant. Three parts:
--   1. device_signals    — peppered device/IP fingerprints per user per event.
--                          The equality tokens /api/referral cross-checks to
--                          catch same-device / same-IP multi-accounting.
--   2. referrals columns — the fraud verdict + the min-wager / delayed-payout
--                          state machine (flagged, unlock time, paid time).
--   3. qualify_referral() / pay_referral() — SECURITY DEFINER RPCs that enforce
--                          the MIN-WAGER gate then the DELAYED-PAYOUT window and
--                          credit the referrer ONLY through adjust_balance().
--                          No balance is ever written directly.
--
-- Raw IP / UA / fingerprints are NEVER stored — only one-way hashes (peppered
-- with FRAUD_HASH_SECRET on the app side). device_signals is RLS-locked; the
-- app writes it with the service_role key (bypasses RLS).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) DEVICE SIGNALS — one row per (user, observation).
-- ----------------------------------------------------------------------------
create table if not exists device_signals (
  id           bigserial primary key,
  user_id      uuid not null references profiles(id) on delete cascade,
  event        text not null default 'unknown'
                 check (event in ('signup','login','bet','referral','deposit','withdraw','unknown')),
  ip_hash      text,   -- sha256(pepper | ip)
  subnet_hash  text,   -- sha256(pepper | /24 or /48)   (softer match)
  device_hash  text,   -- sha256(pepper | client fingerprint)
  ua_hash      text,
  lang_hash    text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_devsig_user   on device_signals(user_id);
create index if not exists idx_devsig_device on device_signals(device_hash);
create index if not exists idx_devsig_ip      on device_signals(ip_hash);
create index if not exists idx_devsig_created on device_signals(created_at desc);

alter table device_signals enable row level security;
-- Users may read only their own signals; nobody may write from the client.
-- The app (/api/fraud/signal, /api/referral) writes via the service_role key.
create policy "devsig: read own" on device_signals for select using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 2) REFERRALS — fraud + qualification state.
-- ----------------------------------------------------------------------------
alter table referrals add column if not exists referred_ip_hash     text;
alter table referrals add column if not exists referred_device_hash text;
alter table referrals add column if not exists referrer_ip_hash     text;
alter table referrals add column if not exists flagged              boolean not null default false;
alter table referrals add column if not exists flag_reason          text;
alter table referrals add column if not exists min_wager_required   numeric(15,2) not null default 0;
alter table referrals add column if not exists reward_unlock_at     timestamptz;   -- payable only at/after this instant
alter table referrals add column if not exists paid_at              timestamptz;

create index if not exists idx_ref_referred_device on referrals(referred_device_hash);
create index if not exists idx_ref_status          on referrals(status);

-- ----------------------------------------------------------------------------
-- 3a) QUALIFY — move a pending referral to 'qualified' once the FILLEUL has
--     wagered at least min_wager, arming the delayed-payout clock. Flagged rows
--     are never auto-qualified (a human must clear the flag first).
--
--     total wager = sum of the referred player's settled bet amounts.
--     Call from the game-server (after each settle) or a cron.
-- ----------------------------------------------------------------------------
create or replace function qualify_referral(
  p_referred  uuid,
  p_bonus     numeric default 500,
  p_delay     interval default '72 hours'
) returns text
language plpgsql security definer set search_path = public as $$
declare
  r          referrals%rowtype;
  wagered    numeric;
begin
  select * into r from referrals where referred_id = p_referred for update;
  if not found then return 'no_referral'; end if;
  if r.flagged then return 'flagged'; end if;
  if r.status <> 'pending' then return r.status; end if;

  select coalesce(sum(amount), 0) into wagered from bets where user_id = p_referred;
  if wagered < r.min_wager_required then return 'pending'; end if;

  update referrals
     set status = 'qualified',
         qualified_at = now(),
         reward_amount = p_bonus,
         reward_unlock_at = now() + p_delay
   where id = r.id;
  return 'qualified';
end; $$;

-- ----------------------------------------------------------------------------
-- 3b) PAY — credit the PARRAIN once the payout delay has elapsed. The ONLY money
--     path is adjust_balance(). Idempotent: a 'paid' row is never paid twice;
--     a flagged row is never paid at all.
--     Call from a cron / the game-server after qualify_referral().
-- ----------------------------------------------------------------------------
create or replace function pay_referral(p_referral bigint)
returns text
language plpgsql security definer set search_path = public as $$
declare r referrals%rowtype;
begin
  select * into r from referrals where id = p_referral for update;
  if not found then return 'not_found'; end if;
  if r.flagged then return 'flagged'; end if;
  if r.status = 'paid' then return 'already_paid'; end if;
  if r.status <> 'qualified' then return 'not_qualified'; end if;
  if r.reward_unlock_at is null or now() < r.reward_unlock_at then return 'locked'; end if;

  perform adjust_balance(r.referrer_id, r.reward_amount, 'referral_bonus', 'referral:' || r.id);

  update referrals set status = 'paid', paid_at = now() where id = r.id;
  return 'paid';
end; $$;

-- Convenience: sweep every qualified-and-unlocked, unflagged referral (cron job).
create or replace function pay_due_referrals()
returns integer
language plpgsql security definer set search_path = public as $$
declare cnt integer := 0; rid bigint;
begin
  for rid in
    select id from referrals
     where status = 'qualified' and flagged = false
       and reward_unlock_at is not null and now() >= reward_unlock_at
  loop
    if pay_referral(rid) = 'paid' then cnt := cnt + 1; end if;
  end loop;
  return cnt;
end; $$;

-- NOTE: qualify_referral / pay_referral / pay_due_referrals are SECURITY DEFINER
-- and RLS-bypassing by design — they are the ONLY sanctioned way a referral bonus
-- reaches a balance, and they run server-side (game-server service_role or a
-- scheduled job), never from an authenticated client session.
