-- ============================================================================
-- PillarPayout — 0008 ATTRIBUTION SPINE (idempotent, RLS-safe)
-- ----------------------------------------------------------------------------
-- WHY: the cold-start plan is PAID ambassadors + friends + ads, funded from a
-- 100 000 FCFA float. Nothing tied a player back to the campaign or the person
-- that produced them, so every franc spent was unmeasurable. This migration is
-- the SPINE the admin console and the ambassador dashboard both read.
--
-- IT DELIBERATELY BUILDS ON — AND DOES NOT DUPLICATE — 0007:
--   • 0007_acquisition          gave profiles.acq_source/medium/campaign/acq_at
--                               (coarse first touch) and `campaign_spend`.
--   • 0007_referral_attribution gave referral_clicks + referrals.campaign/source.
--   • 0001 / 0003               gave referrals, profiles.referral_code /
--                               referred_by / is_ambassador and the anti-abuse
--                               state machine.
-- 0008 adds the two things still missing and joins everything into one report:
--   1. user_attribution — the FULL first touch (utm_content / utm_term, the paid
--      CLICK ID, landing path, referrer host, the ?ref= code), one immutable row
--      per player. profiles.acq_* keeps only three coarse labels; an ad platform
--      cannot be reconciled without a click id, and an ambassador link that was
--      never formally applied left no trace at all.
--   2. campaign_spend gains currency + ambassador_id + the generated grouping key
--      the reports join on. Its existing columns are LEFT UNTOUCHED so the admin
--      route written against 0007 keeps working.
--   3. campaign_performance() / ambassador_performance() — signups, players who
--      placed >= 1 REAL bet, wagered, bonus cost, referral cost, spend, net, CPA.
--
-- SAFETY (matches 0005 / 0006):
--   • every statement is safe to re-run on the LIVE database;
--   • new tables get RLS with NO policy → anon/authenticated can neither read
--     nor write; only the service_role key (which bypasses RLS) touches them;
--   • the rollup functions are REVOKEd from public/anon/authenticated;
--   • nothing here touches the fairness engine, balances, the referral money
--     path (qualify_referral / pay_referral) or any anti-abuse rule. Attribution
--     is reporting metadata — it grants no money and unlocks no bonus.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 0) Columns 0008 READS but does not own. Declared idempotently so this file is
--    self-sufficient whatever order the three 0007 migrations were applied in.
--    (Identical definitions to 0007_acquisition — re-running is a no-op.)
-- ----------------------------------------------------------------------------
alter table profiles add column if not exists acq_source   text;
alter table profiles add column if not exists acq_medium   text;
alter table profiles add column if not exists acq_campaign text;
alter table profiles add column if not exists acq_at       timestamptz;


-- ----------------------------------------------------------------------------
-- 1) FIRST-TOUCH ATTRIBUTION — one immutable row per player.
--
--    A LINKED table, not more columns on profiles: profiles is guarded by
--    trg_profiles_guard (0005) and sits on the hot path of every balance read.
--    user_id is the PRIMARY KEY, which is what makes "first touch wins" a
--    property of the SCHEMA rather than of application code — the signup route
--    inserts with `on conflict do nothing`, so a later last-touch visit can
--    never overwrite the ambassador who actually earned the player.
-- ----------------------------------------------------------------------------
create table if not exists user_attribution (
  user_id uuid primary key references profiles(id) on delete cascade
);

alter table user_attribution add column if not exists utm_source    text;
alter table user_attribution add column if not exists utm_medium    text;
alter table user_attribution add column if not exists utm_campaign  text;
alter table user_attribution add column if not exists utm_content   text;
alter table user_attribution add column if not exists utm_term      text;
-- The paid-click identifier (gclid / fbclid / ttclid / …) and which network it
-- came from — the only way an ad platform's own reporting can be reconciled
-- against ours when the platform disagrees about who it sent.
alter table user_attribution add column if not exists click_id      text;
alter table user_attribution add column if not exists click_id_type text;
-- Where they landed, and where from. Only the referrer HOST is kept: full
-- referrer URLs carry query strings (sometimes tokens) and add nothing here.
alter table user_attribution add column if not exists landing_path  text;
alter table user_attribution add column if not exists referrer_host text;
-- The ambassador code carried by the link (?ref= / /r/<code>), captured even
-- when the player never formally applies it through /api/referral. That gap is
-- real and used to be invisible.
alter table user_attribution add column if not exists ref_code      text;
-- When the BROWSER first saw them (often days before signup) vs. when the row
-- was written server-side. The gap between the two is the consideration window.
alter table user_attribution add column if not exists first_seen_at timestamptz;
alter table user_attribution add column if not exists attributed_at timestamptz not null default now();

-- The single key every report groups by, generated from immutable inputs so it
-- can never drift out of sync with the utm_* columns it summarises. Values are
-- already slugged client-side (lib/acquisition.slug), so a campaign typed into
-- the admin spend form and a ?utm_campaign= in a link collapse onto one token.
alter table user_attribution add column if not exists campaign_key text
  generated always as (
    lower(coalesce(nullif(utm_campaign, ''), nullif(utm_source, ''), 'direct'))
  ) stored;

alter table user_attribution drop constraint if exists user_attribution_click_type_chk;
alter table user_attribution add constraint user_attribution_click_type_chk
  check (click_id_type is null or click_id_type in
    ('gclid', 'fbclid', 'ttclid', 'msclkid', 'twclid', 'li_fat_id', 'igshid'));

create index if not exists idx_user_attr_campaign on user_attribution(campaign_key);
create index if not exists idx_user_attr_ref_code on user_attribution(lower(ref_code));
create index if not exists idx_user_attr_source   on user_attribution(utm_source);
create index if not exists idx_user_attr_at       on user_attribution(attributed_at desc);

-- RLS with NO policy = deny every client read and write. /api/attribution writes
-- it with the service_role key; the reports read it the same way.
alter table user_attribution enable row level security;
revoke all on user_attribution from anon, authenticated;


-- ----------------------------------------------------------------------------
-- 2) CAMPAIGN SPEND — the money-OUT side. Entered by the operator; nothing can
--    infer it, and CPA is impossible without it.
--
--    Created by 0007_acquisition; re-declared here with the SAME shape so 0008
--    stands alone, then extended. Existing columns are never renamed or dropped
--    — the admin spend form written against 0007 keeps working unchanged.
-- ----------------------------------------------------------------------------
create table if not exists campaign_spend (
  id          bigserial     primary key,
  channel     text          not null,                 -- facebook | tiktok | whatsapp | ambassadeur | terrain | autre
  campaign    text          not null,                 -- free slug, matched against the attribution campaign key
  amount      numeric(15,2) not null check (amount > 0),
  spend_date  date          not null default current_date,
  note        text,
  created_by  uuid          references profiles(id) on delete set null,
  created_at  timestamptz   not null default now()
);

-- Multi-currency is not hypothetical: an ad account billed in EUR/USD next to
-- FCFA cash would silently corrupt every total if summed blind. Default XAF.
alter table campaign_spend add column if not exists currency text not null default 'XAF';
alter table campaign_spend drop constraint if exists campaign_spend_currency_chk;
alter table campaign_spend add constraint campaign_spend_currency_chk
  check (currency ~ '^[A-Z]{3}$');

-- Cash paid to a PERSON outside the automated referral bonus (a flat fee, a
-- bounty, airtime). Such a row is excluded from the campaign rollup and lands
-- on that ambassador's line instead, so it is counted exactly once.
alter table campaign_spend add column if not exists ambassador_id uuid references profiles(id) on delete set null;

-- The join key, generated so a typed campaign and a link's utm_campaign meet.
alter table campaign_spend add column if not exists campaign_key text
  generated always as (lower(campaign)) stored;

create index if not exists idx_camp_spend_key on campaign_spend(campaign_key);
create index if not exists idx_camp_spend_amb on campaign_spend(ambassador_id);

alter table campaign_spend enable row level security;
revoke all on campaign_spend from anon, authenticated;


-- ----------------------------------------------------------------------------
-- 3) BASE VIEW — one row per player with attribution AND economics resolved.
--    Everything downstream aggregates THIS, so "a player", "wagered" and
--    "bonus cost" are each defined in exactly one place.
--
--      is_player     profiles.real_bet_count > 0 (0004) — they staked REAL money
--                    at least once. Bonus-only activity is not a player.
--      wagered       sum of every bet they placed.
--      ggr           wagered − winnings. House REVENUE, not profit; the costs
--                    are subtracted in the rollups below.
--      bonus_cost    bonus granted and not forfeited. A forfeited grant never
--                    left the house, so it is not a cost.
--      referral_cost the referral bonus actually PAID for this player (status
--                    'paid' only — pending/qualified money has not moved).
--      campaign_key  user_attribution first, then the coarse profiles.acq_*
--                    stamp, else 'direct'. Nobody is silently dropped.
--      ambassador_id the formal referrer if the code was applied, otherwise the
--                    owner of the ?ref= code that brought them. The second case
--                    is the one that used to vanish entirely.
-- ----------------------------------------------------------------------------
-- Dropped first: CREATE OR REPLACE VIEW cannot change an existing column list,
-- so a re-run after any edit here would fail. Nothing depends on it yet except
-- the two functions below, which are recreated immediately after.
drop view if exists v_attribution_player cascade;
create view v_attribution_player as
with bet_roll as (
  select b.user_id                    as user_id,
         sum(b.amount)                as wagered,
         sum(coalesce(b.winnings, 0)) as winnings,
         count(*)                     as bet_count
    from bets b
   group by b.user_id
),
bonus_roll as (
  select g.user_id            as user_id,
         sum(g.amount)        as bonus_cost
    from bonus_grants g
   where g.status <> 'forfeited'
   group by g.user_id
)
select
  p.id                                     as user_id,
  p.username                               as username,
  p.created_at                             as signed_up_at,
  coalesce(
    nullif(a.campaign_key, 'direct'),
    nullif(lower(p.acq_campaign), ''),
    nullif(lower(p.acq_source), ''),
    'direct'
  )                                        as campaign_key,
  coalesce(a.utm_source, p.acq_source)     as utm_source,
  coalesce(a.utm_medium, p.acq_medium)     as utm_medium,
  coalesce(a.utm_campaign, p.acq_campaign) as utm_campaign,
  a.utm_content                            as utm_content,
  a.utm_term                               as utm_term,
  a.click_id                               as click_id,
  a.click_id_type                          as click_id_type,
  a.landing_path                           as landing_path,
  a.referrer_host                          as referrer_host,
  a.ref_code                               as ref_code,
  a.first_seen_at                          as first_seen_at,
  coalesce(a.attributed_at, p.acq_at)      as attributed_at,
  coalesce(rp.id, cp.id)                   as ambassador_id,
  coalesce(rp.username, cp.username)       as ambassador_username,
  (p.real_bet_count > 0)                   as is_player,
  coalesce(br.bet_count, 0)                as bet_count,
  coalesce(br.wagered, 0)                  as wagered,
  coalesce(br.winnings, 0)                 as player_winnings,
  coalesce(br.wagered, 0) - coalesce(br.winnings, 0)                     as ggr,
  coalesce(bg.bonus_cost, 0)                                             as bonus_cost,
  case when r.status = 'paid' then coalesce(r.reward_amount, 0) else 0 end as referral_cost,
  r.status                                 as referral_status,
  coalesce(r.flagged, false)               as referral_flagged
from profiles p
left join user_attribution a on a.user_id = p.id
-- unique(referred_id) on referrals (0001) keeps this join 1:1
left join referrals r        on r.referred_id = p.id
left join profiles rp        on rp.id = r.referrer_id
left join profiles cp        on lower(cp.referral_code) = lower(nullif(a.ref_code, ''))
left join bet_roll br        on br.user_id = p.id
left join bonus_roll bg      on bg.user_id = p.id;

revoke all on v_attribution_player from anon, authenticated;


-- ----------------------------------------------------------------------------
-- 4a) CAMPAIGN ROLLUP — per campaign, over an optional window (NULL = all time;
--     p_from / p_to are inclusive calendar days, on the SIGNUP date).
--
--     FULL OUTER JOIN on purpose: a campaign that was PAID FOR and produced
--     ZERO signups is the most important row on this report, and an inner or
--     left join would silently hide exactly the money that was wasted.
--
--       net = ggr − bonus_cost − referral_cost − spend
--     i.e. what the house actually kept from the players a campaign bought,
--     after every cost attributable to them. At cold start this is usually
--     negative — that is the honest number, and it is the point.
-- ----------------------------------------------------------------------------
-- Dropped first for the same reason as the view: the RETURNS TABLE column list
-- cannot be changed by CREATE OR REPLACE.
drop function if exists campaign_performance(date, date);
create function campaign_performance(
  p_from date default null,
  p_to   date default null
)
returns table (
  campaign_key         text,
  channels             text,
  signups              bigint,
  players              bigint,
  wagered              numeric,
  gross_gaming_revenue numeric,
  bonus_cost           numeric,
  referral_cost        numeric,
  spend                numeric,
  spend_currency       text,
  net                  numeric,
  cost_per_signup      numeric,
  cost_per_player      numeric,
  first_signup_at      timestamptz,
  last_signup_at       timestamptz
)
language sql
stable
set search_path = public
as $$
  with win as (
    select pl.*
      from v_attribution_player pl
     where (p_from is null or pl.signed_up_at >= p_from::timestamptz)
       and (p_to   is null or pl.signed_up_at <  (p_to + 1)::timestamptz)
  ),
  camp as (
    select w.campaign_key                      as campaign_key,
           count(*)                            as signups,
           count(*) filter (where w.is_player) as players,
           coalesce(sum(w.wagered), 0)         as wagered,
           coalesce(sum(w.ggr), 0)             as ggr,
           coalesce(sum(w.bonus_cost), 0)      as bonus_cost,
           coalesce(sum(w.referral_cost), 0)   as referral_cost,
           min(w.signed_up_at)                 as first_signup_at,
           max(w.signed_up_at)                 as last_signup_at
      from win w
     group by w.campaign_key
  ),
  sp as (
    select cs.campaign_key                  as campaign_key,
           coalesce(sum(cs.amount), 0)      as spend,
           case when count(distinct cs.currency) = 1 then min(cs.currency) else 'MIXED' end as spend_currency,
           string_agg(distinct cs.channel, ', ') as channels
      from campaign_spend cs
     where cs.ambassador_id is null          -- ambassador payouts roll up in 4b
       and (p_from is null or cs.spend_date >= p_from)
       and (p_to   is null or cs.spend_date <= p_to)
     group by cs.campaign_key
  )
  select
    coalesce(c.campaign_key, s.campaign_key)                as campaign_key,
    s.channels                                              as channels,
    coalesce(c.signups, 0)                                  as signups,
    coalesce(c.players, 0)                                  as players,
    coalesce(c.wagered, 0)                                  as wagered,
    coalesce(c.ggr, 0)                                      as gross_gaming_revenue,
    coalesce(c.bonus_cost, 0)                               as bonus_cost,
    coalesce(c.referral_cost, 0)                            as referral_cost,
    coalesce(s.spend, 0)                                    as spend,
    coalesce(s.spend_currency, 'XAF')                       as spend_currency,
    coalesce(c.ggr, 0) - coalesce(c.bonus_cost, 0)
      - coalesce(c.referral_cost, 0) - coalesce(s.spend, 0) as net,
    -- No spend logged → no CPA. We return NULL rather than invent a 0 that
    -- would read as "this campaign was free".
    round(nullif(coalesce(s.spend, 0), 0) / nullif(c.signups, 0), 2) as cost_per_signup,
    round(nullif(coalesce(s.spend, 0), 0) / nullif(c.players, 0), 2) as cost_per_player,
    c.first_signup_at                                       as first_signup_at,
    c.last_signup_at                                        as last_signup_at
  from camp c
  full outer join sp s on s.campaign_key = c.campaign_key
  -- biggest campaigns first; a paid campaign with zero signups sorts by spend
  order by 3 desc, 9 desc, 1 asc;
$$;


-- ----------------------------------------------------------------------------
-- 4b) AMBASSADOR ROLLUP — the same economics, per person.
--
--     `signups` counts everyone attributable to that ambassador: those who
--     formally applied the code AND those who merely arrived on their ?ref=
--     link. `signups_confirmed` is the subset with a real `referrals` row — the
--     gap between the two is exactly the leakage worth chasing (people who
--     clicked an ambassador link but never entered the code).
--
--     Ambassador cost = referral bonuses actually PAID (via pay_referral) plus
--     any manual cash logged against them in campaign_spend. Flagged referrals
--     are SURFACED, never netted out: anti-abuse verdicts stay in 0003 and this
--     report must not launder them.
-- ----------------------------------------------------------------------------
drop function if exists ambassador_performance(date, date);
create function ambassador_performance(
  p_from date default null,
  p_to   date default null
)
returns table (
  ambassador_id        uuid,
  username             text,
  referral_code        text,
  is_ambassador        boolean,
  signups              bigint,
  signups_confirmed    bigint,
  flagged              bigint,
  players              bigint,
  wagered              numeric,
  gross_gaming_revenue numeric,
  bonus_cost           numeric,
  referral_paid        numeric,
  manual_spend         numeric,
  total_cost           numeric,
  net                  numeric,
  cost_per_player      numeric,
  last_signup_at       timestamptz
)
language sql
stable
set search_path = public
as $$
  with win as (
    select pl.*
      from v_attribution_player pl
     where pl.ambassador_id is not null
       and (p_from is null or pl.signed_up_at >= p_from::timestamptz)
       and (p_to   is null or pl.signed_up_at <  (p_to + 1)::timestamptz)
  ),
  amb as (
    select w.ambassador_id                                       as ambassador_id,
           count(*)                                              as signups,
           count(*) filter (where w.referral_status is not null) as signups_confirmed,
           count(*) filter (where w.referral_flagged)            as flagged,
           count(*) filter (where w.is_player)                   as players,
           coalesce(sum(w.wagered), 0)                           as wagered,
           coalesce(sum(w.ggr), 0)                               as ggr,
           coalesce(sum(w.bonus_cost), 0)                        as bonus_cost,
           coalesce(sum(w.referral_cost), 0)                     as referral_paid,
           max(w.signed_up_at)                                   as last_signup_at
      from win w
     group by w.ambassador_id
  ),
  sp as (
    select cs.ambassador_id            as ambassador_id,
           coalesce(sum(cs.amount), 0) as manual_spend
      from campaign_spend cs
     where cs.ambassador_id is not null
       and (p_from is null or cs.spend_date >= p_from)
       and (p_to   is null or cs.spend_date <= p_to)
     group by cs.ambassador_id
  )
  select
    coalesce(a.ambassador_id, s.ambassador_id)  as ambassador_id,
    pr.username                                 as username,
    pr.referral_code                            as referral_code,
    coalesce(pr.is_ambassador, false)           as is_ambassador,
    coalesce(a.signups, 0)                      as signups,
    coalesce(a.signups_confirmed, 0)            as signups_confirmed,
    coalesce(a.flagged, 0)                      as flagged,
    coalesce(a.players, 0)                      as players,
    coalesce(a.wagered, 0)                      as wagered,
    coalesce(a.ggr, 0)                          as gross_gaming_revenue,
    coalesce(a.bonus_cost, 0)                   as bonus_cost,
    coalesce(a.referral_paid, 0)                as referral_paid,
    coalesce(s.manual_spend, 0)                 as manual_spend,
    coalesce(a.bonus_cost, 0) + coalesce(a.referral_paid, 0)
      + coalesce(s.manual_spend, 0)             as total_cost,
    coalesce(a.ggr, 0) - coalesce(a.bonus_cost, 0)
      - coalesce(a.referral_paid, 0) - coalesce(s.manual_spend, 0) as net,
    round(nullif(coalesce(a.referral_paid, 0) + coalesce(s.manual_spend, 0), 0)
            / nullif(a.players, 0), 2)          as cost_per_player,
    a.last_signup_at                            as last_signup_at
  from amb a
  full outer join sp s on s.ambassador_id = a.ambassador_id
  left join profiles pr on pr.id = coalesce(a.ambassador_id, s.ambassador_id)
  -- most productive ambassadors first, then by how much their players wagered
  order by 5 desc, 9 desc;
$$;


-- ----------------------------------------------------------------------------
-- 5) LOCK THE ROLLUPS DOWN — service_role only, exactly like 0005.
--    These expose whole-business economics (spend, GGR, net) and every player's
--    wagering. No browser session may ever call them; the admin routes reach
--    them through the service_role admin client, server-side, behind the
--    profiles.role='admin' gate.
-- ----------------------------------------------------------------------------
do $$
declare
  fn text;
  fns text[] := array[
    'public.campaign_performance(date, date)',
    'public.ambassador_performance(date, date)'
  ];
begin
  foreach fn in array fns loop
    if to_regprocedure(fn) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', fn);
      execute format('grant  execute on function %s to service_role', fn);
    end if;
  end loop;
end $$;

-- ============================================================================
-- After this migration:
--   • every attributed signup gets exactly one immutable user_attribution row,
--     written SERVER-SIDE by /api/attribution — the browser never writes the DB;
--   • Eddy logs what he actually paid into campaign_spend (currency + optional
--     ambassador_id);
--   • select * from campaign_performance();                   -- per campaign
--     select * from ambassador_performance();                 -- per person
--     select * from campaign_performance('2026-08-01','2026-08-31');
--     select * from v_attribution_player;                     -- per player
--   all four reachable only with the service_role key.
-- ============================================================================
