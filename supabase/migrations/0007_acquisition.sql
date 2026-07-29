-- ============================================================================
-- PillarPayout — ACQUISITION / CPA attribution
--
-- Eddy's cold start is PAID ambassadors + friends + ads, funded from a 100 000
-- FCFA float. Before this migration nothing tied a player to the franc that
-- bought them: /admin could show GGR but never CPA. Two pieces close that:
--
--   1. campaign_spend  — the money OUT ledger (channel, campaign, amount, day).
--                        Admin-written only (service_role). Without a real spend
--                        row a CPA is theoretical, so the console refuses to
--                        invent one: no spend → no CPA, shown as "—".
--   2. profiles.acq_*  — FIRST-TOUCH attribution stamped SERVER-SIDE by
--                        /api/attribution. The client may only propose the
--                        source/medium/campaign strings; it can never write the
--                        columns itself (0005 revoked UPDATE on profiles from
--                        `authenticated` and re-granted only `username`, so the
--                        column grants below deliberately stay unchanged).
--
-- Ambassador attribution already exists (profiles.referred_by + referrals) and
-- is NOT duplicated here — the admin view reads it as-is.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) CAMPAIGN SPEND — every franc Eddy puts into acquisition.
--    One row per (channel, campaign, day) spend event. Amounts are FCFA.
-- ----------------------------------------------------------------------------
create table if not exists campaign_spend (
  id          bigserial     primary key,
  channel     text          not null,                    -- facebook | tiktok | whatsapp | ambassadeur | terrain | autre
  campaign    text          not null,                    -- free slug, matched against profiles.acq_campaign
  amount      numeric(15,2) not null check (amount > 0),
  spend_date  date          not null default current_date,
  note        text,
  created_by  uuid          references profiles(id) on delete set null,
  created_at  timestamptz   not null default now()
);
create index if not exists idx_campaign_spend_date     on campaign_spend(spend_date desc);
create index if not exists idx_campaign_spend_campaign on campaign_spend(channel, campaign);

-- RLS on, NO policy → every client role is denied. Only the service_role admin
-- client (which bypasses RLS) may read or write it, i.e. /api/admin/analytics
-- behind the profiles.role='admin' gate.
alter table campaign_spend enable row level security;
revoke all on campaign_spend from anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2) FIRST-TOUCH ATTRIBUTION on profiles.
--    acq_at is the write-once latch: set on the first stamp, never overwritten,
--    so a later visit through a different link cannot steal the credit (and a
--    player cannot be re-attributed to inflate a campaign).
-- ----------------------------------------------------------------------------
alter table profiles add column if not exists acq_source   text;
alter table profiles add column if not exists acq_medium   text;
alter table profiles add column if not exists acq_campaign text;
alter table profiles add column if not exists acq_at       timestamptz;

create index if not exists idx_profiles_acq_campaign on profiles(acq_campaign);
create index if not exists idx_profiles_acq_source   on profiles(acq_source);
create index if not exists idx_profiles_referred_by  on profiles(referred_by);
create index if not exists idx_profiles_created_at   on profiles(created_at desc);

-- NOTE ON PRIVILEGES: we intentionally do NOT grant update(acq_*) to
-- `authenticated`. 0005_harden_grants revoked UPDATE on profiles and re-granted
-- only (username); the acquisition columns therefore stay service_role-only and
-- are written exclusively by /api/attribution with the admin client. A client
-- that POSTs a campaign name is proposing a label, never writing a row.
