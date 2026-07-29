-- ============================================================================
-- PillarPayout — 0011 PUBLIC PAYOUT STATS (idempotent)
-- ----------------------------------------------------------------------------
-- Backs the PUBLIC payout-proof surface (/api/payouts → /fairness#paiements).
--
-- THE EXPOSURE RULE — this function exists so the rule is enforced by the
-- DATABASE, not by the discipline of whoever edits the route next:
--
--     PUBLISH TIMES AND COUNTS.  NEVER AMOUNTS.  NEVER BALANCES.
--     NEVER TOTALS.  NEVER GGR.
--
-- payment_transactions.amount is NEVER read here. The function's RETURNS TABLE
-- signature physically cannot carry a monetary value: it returns two DURATIONS
-- (minutes) and one COUNT, and nothing else. A future edit that wants to publish
-- an amount would have to change this signature — a visible, reviewable act —
-- instead of quietly adding a column to a SELECT in JavaScript.
--
-- Why it matters (do not weaken): PillarPayout is pre-licence. A public, dated
-- page stating how much player money is held is documentary evidence of
-- unlicensed activity, a volunteered taxable base, and a public signal of the
-- float's size. Durations and counts answer "do they actually pay?" without
-- disclosing a single franc.
--
-- SECURITY DEFINER because payment_transactions is under RLS; the function is
-- the only aperture, and the aperture is amount-free by construction.
-- ============================================================================

create or replace function public.public_payout_stats(p_days int default 30)
returns table (
  median_minutes  numeric,
  p90_minutes     numeric,
  completed_count bigint,
  window_days     int
)
language sql
stable
security definer
set search_path = public
as $$
  select
    round(percentile_cont(0.5) within group (order by d.mins)::numeric, 1),
    round(percentile_cont(0.9) within group (order by d.mins)::numeric, 1),
    count(d.mins)::bigint,
    greatest(1, least(coalesce(p_days, 30), 90))
  from (
    -- Only timestamps are read. `amount` is not in this SELECT, and the
    -- function's return type has nowhere to put it if it were.
    select extract(epoch from (t.updated_at - t.created_at)) / 60.0 as mins
    from payment_transactions t
    where t.direction  = 'withdrawal'
      and t.status     = 'success'
      and t.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 90)))
      and t.updated_at >= t.created_at
  ) d;
$$;

-- Least privilege: only the server's service_role may call it. The public
-- surface is /api/payouts, which re-whitelists the fields it emits.
revoke all on function public.public_payout_stats(int) from public;
revoke all on function public.public_payout_stats(int) from anon, authenticated;
grant execute on function public.public_payout_stats(int) to service_role;

comment on function public.public_payout_stats(int) is
  'Public payout proof: median/p90 withdrawal DURATION in minutes + completed COUNT over a window. Never returns an amount, balance, total or any value from which one can be derived.';
