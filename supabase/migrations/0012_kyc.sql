-- ============================================================================
-- PillarPayout — 0012 KYC (identity verification before withdrawal)
-- ----------------------------------------------------------------------------
-- The thing a licensed operator cannot go live without: a real, auditable
-- answer to "who is this person we are about to send money to?".
--
-- DESIGN RULES, in the order they matter:
--
--   1. THE GATE IS ON THE WITHDRAWAL, NOT ON PLAY. A player deposits, plays and
--      wins with no friction. Identity is asked for once — at the moment money
--      is about to LEAVE the house. That is where the AML obligation actually
--      sits, and it is also the only moment a player accepts the friction.
--
--   2. STORE THE MINIMUM. Name, date of birth, document type + number, city,
--      phone. THAT IS ALL. There is deliberately NO column for a document
--      SCAN, photo, selfie, or file path, and none may ever be added here:
--      holding images of national ID cards turns this database into a target
--      and a notification obligation. If a scan is ever needed, it belongs in
--      the KYC PROVIDER's vault, never in ours.
--
--   3. WHAT A REAL PROVIDER REPLACES. `provider` defaults to 'manual' — an
--      admin reads the details and decides. When a real provider is wired
--      (Smile ID / Dojah in Cameroon, or INTOUCH's own KYC once the MINAT
--      licence exists), the flow becomes: submit → provider returns a
--      verification id + pass/fail → we keep ONLY `provider`, `provider_ref`
--      and `status`, and `id_number` / `full_name` / `date_of_birth` are
--      NULLED OUT on success (the provider is then the system of record). The
--      columns are nullable-on-purpose so that erasure is a plain UPDATE.
--
--   4. NEVER LOG IDENTITY. No trigger, no admin_logs entry and no server
--      console line in this codebase may carry `id_number`, `full_name` or
--      `date_of_birth`. admin_logs records the DECISION (userId, verdict,
--      reason) — never the document. Grep for `id_number` before adding a log.
--
-- Idempotent: safe to re-run against the live database.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) PROFILE STATE — the four-state machine the whole product reads.
--
--    unverified → pending → verified
--                        ↘ rejected → (resubmit) → pending
--
--    `is_verified` (0001) stays as the legacy boolean so nothing that reads it
--    breaks; it is kept in sync from kyc_status by the admin decision path.
--    kyc_status is the truth from here on.
-- ----------------------------------------------------------------------------
alter table profiles add column if not exists kyc_status text not null default 'unverified';
alter table profiles add column if not exists kyc_submitted_at timestamptz;
alter table profiles add column if not exists kyc_reviewed_at  timestamptz;
alter table profiles add column if not exists kyc_reviewed_by  uuid references profiles(id) on delete set null;
alter table profiles add column if not exists kyc_reject_reason text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_kyc_status_chk') then
    alter table profiles add constraint profiles_kyc_status_chk
      check (kyc_status in ('unverified','pending','verified','rejected'));
  end if;
end $$;

-- Carry the legacy boolean forward so an already-trusted account is not asked
-- to re-verify on the day this ships.
update profiles set kyc_status = 'verified'
  where is_verified is true and kyc_status = 'unverified';

create index if not exists idx_profiles_kyc_status on profiles(kyc_status);

-- ----------------------------------------------------------------------------
-- 2) A PLAYER MUST NOT BE ABLE TO VERIFY THEMSELVES.
--
--    0005 revoked column UPDATE from clients and added a BEFORE UPDATE trigger
--    listing every protected column. kyc_status is a money-gating column: it is
--    added to that list here. Without this, an authenticated session could
--    PATCH profiles.kyc_status='verified' and walk straight through the
--    withdrawal gate.
-- ----------------------------------------------------------------------------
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
  -- 0012: identity state is a money gate, not a preference.
  or new.kyc_status               is distinct from old.kyc_status
  or new.kyc_submitted_at         is distinct from old.kyc_submitted_at
  or new.kyc_reviewed_at          is distinct from old.kyc_reviewed_at
  or new.kyc_reviewed_by          is distinct from old.kyc_reviewed_by
  or new.kyc_reject_reason        is distinct from old.kyc_reject_reason
  then
    raise exception
      'profiles: protected columns (balance/real_balance/bonus_balance/role/is_*/kyc_*/referral/insurance) can only be changed by the service role';
  end if;
  return new;
end $$;

drop trigger if exists trg_profiles_guard on profiles;
create trigger trg_profiles_guard
  before update on profiles
  for each row execute function profiles_guard_protected_cols();

-- ----------------------------------------------------------------------------
-- 3) SUBMISSIONS — one row per attempt, so a rejection and its resubmission are
--    both auditable. The regulator's question is "show me your file on this
--    player"; this table is that file.
--
--    NO DOCUMENT IMAGES. See rule 2 at the top. Do not add `document_url`,
--    `selfie_path`, `scan`, or a storage bucket reference.
-- ----------------------------------------------------------------------------
create table if not exists kyc_submissions (
  id            bigserial primary key,
  user_id       uuid not null references profiles(id) on delete cascade,

  -- Minimal identity. Nullable so a provider migration can ERASE them in place
  -- once `provider_ref` becomes the system of record (see rule 3).
  full_name     text,
  date_of_birth date,
  id_type       text check (id_type in ('cni','passport','permis')),
  id_number     text,
  id_country    text not null default 'CM',
  city          text,
  phone         text,

  status        text not null default 'pending' check (status in ('pending','verified','rejected')),
  reject_reason text,

  -- 'manual' today. 'smileid' | 'dojah' | 'intouch' when a real provider lands —
  -- at which point provider_ref holds THEIR verification id and the identity
  -- columns above are nulled.
  provider      text not null default 'manual',
  provider_ref  text,

  reviewed_by   uuid references profiles(id) on delete set null,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now()
);

create index if not exists idx_kyc_sub_user   on kyc_submissions(user_id, created_at desc);
create index if not exists idx_kyc_sub_status on kyc_submissions(status, created_at);

-- At most ONE open submission per player: a queue with two "pending" rows for
-- the same person is a queue an operator will action twice.
create unique index if not exists uniq_kyc_sub_pending
  on kyc_submissions(user_id) where status = 'pending';

-- ----------------------------------------------------------------------------
-- 4) RLS — a player may READ their own file (so /profile/verification can show
--    "en cours d'examen" / the rejection reason) and may write NOTHING. Every
--    insert and every decision goes through the server's service_role client:
--    /api/kyc (submit) and /api/admin/payouts (decide).
-- ----------------------------------------------------------------------------
alter table kyc_submissions enable row level security;

drop policy if exists "kyc: read own" on kyc_submissions;
create policy "kyc: read own" on kyc_submissions
  for select using (auth.uid() = user_id);

revoke insert, update, delete on kyc_submissions from anon, authenticated;

-- ============================================================================
-- After this migration:
--   profiles.kyc_status        → the gate read by lib/kyc.js
--   kyc_submissions            → the auditable file, written only server-side
--   POST /api/kyc              → player submits (status → pending)
--   POST /api/admin/payouts    → admin verifies / rejects (status → verified|rejected)
--   POST /api/payments/withdraw→ HARD REFUSAL while KYC_REQUIRED=1 and not verified
-- Nothing here credits, debits, or exposes a balance.
-- ============================================================================
