-- ============================================================================
-- PillarPayout — Referral ATTRIBUTION (the missing top of the funnel)
--
-- Before this migration the referral graph started at SIGNUP: we knew who
-- referred whom, but nothing about the click that produced it. That made every
-- franc of ambassador pay and every franc of ad spend unmeasurable — you could
-- not tell a code that gets 300 taps and 2 signups from one that gets 4 taps
-- and 2 signups.
--
-- This adds ONE table, `referral_clicks`, written server-side by /r/[code]
-- (never by the client), plus a campaign label on `referrals` so a signup can
-- be traced back to the campaign that paid for it.
--
-- Privacy: exactly like device_signals, we store only PEPPERED ONE-WAY HASHES
-- of the IP / user-agent (lib/fraud.hashSignal). No raw IP, no raw UA, no
-- cookie value, no PII of any kind.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) REFERRAL CLICKS — one row per de-duplicated visit to /r/<code>.
--    De-duplication (same code + ip_hash + ua_hash inside a short window) is
--    enforced in the route, not here: an honest "clicks" number is a number an
--    ambassador can't inflate by refreshing, and a bot preview (WhatsApp link
--    unfurling, facebookexternalhit) is never counted at all.
-- ----------------------------------------------------------------------------
create table if not exists referral_clicks (
  id                bigserial primary key,
  code              text not null,                                   -- the code as typed in the URL (lowercased)
  referrer_id       uuid references profiles(id) on delete cascade,   -- null = code did not resolve (typo / dead link)
  campaign          text,                                            -- ?c= — ad set / flyer / whatsapp blast
  source            text,                                            -- ?s= — whatsapp | facebook | tiktok | affiche …
  ip_hash           text,
  subnet_hash       text,
  ua_hash           text,
  converted_user_id uuid references profiles(id) on delete set null,  -- the account this click produced, if any
  converted_at      timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists idx_rclick_referrer on referral_clicks(referrer_id, created_at desc);
create index if not exists idx_rclick_code     on referral_clicks(code);
create index if not exists idx_rclick_created  on referral_clicks(created_at desc);
-- The de-dupe lookup: "have I already seen this fingerprint on this code lately?"
create index if not exists idx_rclick_dedupe   on referral_clicks(code, ip_hash, ua_hash, created_at desc);
create index if not exists idx_rclick_campaign on referral_clicks(campaign) where campaign is not null;

alter table referral_clicks enable row level security;

-- An ambassador may read their OWN clicks (that is their dashboard). Nobody may
-- write from a client session — /r/[code] writes with the service_role key.
drop policy if exists "rclick: read own" on referral_clicks;
create policy "rclick: read own" on referral_clicks
  for select using (auth.uid() = referrer_id);

-- ----------------------------------------------------------------------------
-- 2) REFERRALS — carry the campaign / source through to the signup, so spend
--    can be attributed all the way down to a qualified, paying player.
-- ----------------------------------------------------------------------------
alter table referrals add column if not exists campaign text;
alter table referrals add column if not exists source   text;
create index if not exists idx_ref_campaign on referrals(campaign) where campaign is not null;

-- ----------------------------------------------------------------------------
-- 3) Funnel roll-up for ONE ambassador. SECURITY DEFINER but self-scoped:
--    it only ever reads the caller's own rows (auth.uid()), so it is safe to
--    grant to authenticated. The web app reads through the service_role route
--    (/api/referral) instead; this exists for admin/analytics and as a single
--    source of truth for the funnel maths.
-- ----------------------------------------------------------------------------
create or replace function my_referral_funnel()
returns table (
  clicks         bigint,
  signups        bigint,
  players        bigint,
  total_wagered  numeric,
  pending_count  bigint,
  qualified_sum  numeric,
  paid_sum       numeric
)
language sql security definer set search_path = public stable as $$
  with me as (select auth.uid() as id),
  filleuls as (
    select r.referred_id, r.status, r.reward_amount
      from referrals r, me where r.referrer_id = me.id
  ),
  wagers as (
    select b.user_id, sum(b.amount) as wagered
      from bets b
     where b.user_id in (select referred_id from filleuls)
     group by b.user_id
  )
  select
    (select count(*) from referral_clicks c, me where c.referrer_id = me.id),
    (select count(*) from filleuls),
    (select count(*) from wagers where wagered > 0),
    (select coalesce(sum(wagered), 0) from wagers),
    (select count(*) from filleuls where status = 'pending'),
    (select coalesce(sum(reward_amount), 0) from filleuls where status = 'qualified'),
    (select coalesce(sum(reward_amount), 0) from filleuls where status = 'paid');
$$;

revoke all on function my_referral_funnel() from public, anon;
grant execute on function my_referral_funnel() to authenticated;

-- ============================================================================
-- After this migration the funnel is complete and measurable:
--   click (/r/<code>) → signup (referrals) → player (>=1 bet) → wager → payout.
-- Nothing here credits money. Payout stays behind qualify_referral() +
-- pay_referral() (migration 0003): min-wager unlock, then the delayed window.
-- ============================================================================
