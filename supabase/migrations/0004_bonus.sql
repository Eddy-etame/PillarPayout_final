-- ============================================================================
-- PillarPayout — BONUS / WALLET money-engine (backend-authoritative)
-- ----------------------------------------------------------------------------
-- Segregates the single spendable `profiles.balance` into two authoritative
-- pools while preserving the invariant that the engine already relies on:
--
--        balance  =  real_balance  +  bonus_balance         (ALWAYS)
--
--   • real_balance  — withdrawable cash (deposits, winnings, converted bonus).
--   • bonus_balance — locked promotional credit. NEVER withdrawable directly:
--                     it only becomes real by clearing 3x wagering, or is
--                     FORFEITED the moment the player withdraws with it unwagered.
--
-- Every mutation goes through a SECURITY DEFINER function (service role only);
-- RLS blocks all direct writes. The hidden deposit-match taper and the daily
-- budget live in tables that are NEVER exposed to the client (RLS on, no read
-- policy) — the only number a player is ever shown is the honest, pre-computed
-- bonus for their exact deposit (bonus_quote), so the "+100%" headline can never
-- become false advertising.
--
-- Money account (house float) starts at 100,000 FCFA. Hard daily bonus budget =
-- 5% of float (~5,000 FCFA/day) and AUTO-PAUSES when spent — the engine can never
-- over-commit the float.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. SEGREGATED WALLET COLUMNS
-- ----------------------------------------------------------------------------
alter table profiles add column if not exists real_balance   numeric(15,2) not null default 0 check (real_balance  >= 0);
alter table profiles add column if not exists bonus_balance  numeric(15,2) not null default 0 check (bonus_balance >= 0);
-- count of settled bets that consumed REAL money — the withdrawal gate ("≥1 real bet").
alter table profiles add column if not exists real_bet_count integer       not null default 0;

-- Backfill: every FCFA already on the books is real, withdrawable cash.
update profiles set real_balance = balance where real_balance = 0 and balance > 0;

-- ----------------------------------------------------------------------------
-- 2. TUNABLES (house float + the HIDDEN taper knobs — never client-readable)
-- ----------------------------------------------------------------------------
create table if not exists bonus_settings (
  id                  boolean       primary key default true check (id),   -- singleton
  house_float         numeric(15,2) not null default 100000,               -- money account
  daily_budget_rate   numeric(6,4)  not null default 0.05,                 -- 5% of float / day
  base_match_pct      numeric(6,4)  not null default 1.00,                 -- headline "+100%"
  base_cap            numeric(15,2) not null default 1000,                 -- start cap 1000 FCFA
  wager_multiplier    numeric(5,2)  not null default 3.0,                  -- 3x wagering
  max_bet_while_bonus numeric(15,2) not null default 5000,                 -- max-bet-while-bonus
  signup_max          numeric(15,2) not null default 500                   -- free-credit cap
);
insert into bonus_settings(id) values (true) on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- 3. BONUS GRANTS (one row per bonus, with its own wagering meter)
-- ----------------------------------------------------------------------------
create table if not exists bonus_grants (
  id                bigserial     primary key,
  user_id           uuid          not null references profiles(id) on delete cascade,
  type              text          not null check (type in ('signup','deposit_match','manual','luck')),
  amount            numeric(15,2) not null check (amount > 0),
  wagering_required numeric(15,2) not null,
  wagered           numeric(15,2) not null default 0,
  status            text          not null default 'active' check (status in ('active','converted','forfeited')),
  source_ref        text,                         -- e.g. 'deposit:<payTxId>' for idempotency
  created_at        timestamptz   default now(),
  converted_at      timestamptz,
  forfeited_at      timestamptz
);
create index if not exists idx_bonus_grants_user   on bonus_grants(user_id);
create index if not exists idx_bonus_grants_active on bonus_grants(user_id, status);
-- One grant per (type, source_ref) — dedupes deposit matches on webhook retries.
create unique index if not exists uniq_bonus_grant_source
  on bonus_grants(type, source_ref) where source_ref is not null;

-- ----------------------------------------------------------------------------
-- 4. DAILY BUDGET LEDGER (auto-pause guard)
-- ----------------------------------------------------------------------------
create table if not exists bonus_budget (
  day            date          primary key,
  spent          numeric(15,2) not null default 0 check (spent >= 0),
  float_snapshot numeric(15,2) not null default 100000,
  paused         boolean       not null default false
);

-- ----------------------------------------------------------------------------
-- 5. BUDGET HELPERS
-- ----------------------------------------------------------------------------
-- Today's remaining bonus budget = 5% of float − already spent. Materialises the
-- day row (snapshotting the float) on first touch. Returns >= 0.
create or replace function bonus_budget_remaining()
returns numeric language plpgsql security definer set search_path = public as $$
declare s bonus_settings; daily numeric; spent_today numeric;
begin
  select * into s from bonus_settings where id;
  daily := s.house_float * s.daily_budget_rate;
  insert into bonus_budget(day, spent, float_snapshot)
    values (current_date, 0, s.house_float)
    on conflict (day) do nothing;
  select spent into spent_today from bonus_budget where day = current_date;
  return greatest(0, daily - coalesce(spent_today, 0));
end; $$;

-- Charge the budget; flip the auto-pause flag when the day's float allowance is gone.
create or replace function _bonus_charge_budget(p_amount numeric)
returns void language plpgsql security definer set search_path = public as $$
declare s bonus_settings; daily numeric;
begin
  if p_amount <= 0 then return; end if;
  select * into s from bonus_settings where id;
  daily := s.house_float * s.daily_budget_rate;
  insert into bonus_budget(day, spent, float_snapshot)
    values (current_date, p_amount, s.house_float)
    on conflict (day) do update
      set spent  = bonus_budget.spent + excluded.spent,
          paused = (bonus_budget.spent + excluded.spent) >= daily;
end; $$;

-- Full wallet snapshot (service role) used by the game-server wallet + endpoints.
-- Defined here so the wallet_bet / wallet_payout functions below can return it.
create or replace function bonus_status(p_user uuid)
returns json language plpgsql security definer set search_path = public as $$
declare s bonus_settings; res json;
begin
  select * into s from bonus_settings where id;
  select json_build_object(
    'balance',            p.balance,
    'real_balance',       p.real_balance,
    'bonus_balance',      p.bonus_balance,
    'has_active_bonus',   exists(select 1 from bonus_grants b where b.user_id = p.id and b.status = 'active'),
    'active_bonus',       coalesce((select sum(amount)            from bonus_grants b where b.user_id = p.id and b.status = 'active'), 0),
    'wagered',            coalesce((select sum(wagered)           from bonus_grants b where b.user_id = p.id and b.status = 'active'), 0),
    'wagering_required',  coalesce((select sum(wagering_required) from bonus_grants b where b.user_id = p.id and b.status = 'active'), 0),
    'has_real_bet',       p.real_bet_count > 0,
    'max_bet_while_bonus', s.max_bet_while_bonus
  ) into res from profiles p where p.id = p_user;
  return res;
end; $$;

-- ----------------------------------------------------------------------------
-- 6. GRANT (the single writer that mints bonus + preserves the invariant)
-- ----------------------------------------------------------------------------
-- Clamps the requested bonus to whatever budget remains (never over-commits the
-- float), inserts the grant with a 3x wagering target, moves the money into the
-- LOCKED bonus pool, charges the budget, and logs a transaction. Returns the
-- amount actually granted (0 when the budget is exhausted / auto-paused).
create or replace function grant_bonus(
  p_user uuid, p_type text, p_amount numeric, p_source_ref text default null
) returns numeric language plpgsql security definer set search_path = public as $$
declare s bonus_settings; remaining numeric; granted numeric; req numeric;
begin
  select * into s from bonus_settings where id;

  -- Idempotency: a (type, source_ref) that already granted returns its amount.
  if p_source_ref is not null then
    select amount into granted from bonus_grants
      where type = p_type and source_ref = p_source_ref limit 1;
    if found then return granted; end if;
  end if;

  remaining := bonus_budget_remaining();
  granted   := floor(least(greatest(p_amount, 0), remaining));
  if granted <= 0 then return 0; end if;

  req := round(granted * s.wager_multiplier, 2);

  insert into bonus_grants(user_id, type, amount, wagering_required, source_ref)
    values (p_user, p_type, granted, req, p_source_ref)
    on conflict (type, source_ref) where source_ref is not null do nothing;
  if not found then
    -- Lost the idempotency race — return the winner's amount, charge nothing.
    select amount into granted from bonus_grants
      where type = p_type and source_ref = p_source_ref limit 1;
    return coalesce(granted, 0);
  end if;

  update profiles
     set bonus_balance = bonus_balance + granted,
         balance       = balance + granted
   where id = p_user;

  perform _bonus_charge_budget(granted);

  insert into transactions(user_id, type, amount, balance_after, ref)
    select p_user, 'bonus', granted, balance, coalesce(p_source_ref, p_type)
      from profiles where id = p_user;

  return granted;
end; $$;

-- ----------------------------------------------------------------------------
-- 7. DEPOSIT-MATCH — the HIDDEN dynamic taper, honest at the point of deposit
-- ----------------------------------------------------------------------------
-- matchPct & cap start at +100% / 1000 FCFA and are a HIDDEN function of the
-- remaining daily budget (taper down as it depletes) and the float (scale up as
-- it grows). NEVER disclosed. The RETURNED number, however, is the exact bonus
-- the deposit screen shows before confirm — advertising +100% and paying less is
-- illegal, so the shown figure is always the real one.
create or replace function bonus_quote(p_deposit numeric)
returns numeric language plpgsql security definer set search_path = public as $$
declare s bonus_settings; daily numeric; remaining numeric; frac numeric;
        float_scale numeric; match_pct numeric; cap numeric; raw numeric;
begin
  if p_deposit is null or p_deposit <= 0 then return 0; end if;
  select * into s from bonus_settings where id;
  daily     := s.house_float * s.daily_budget_rate;
  remaining := bonus_budget_remaining();
  if remaining <= 0 or daily <= 0 then return 0; end if;      -- auto-paused

  frac        := least(1.0, remaining / daily);               -- 0..1 budget health
  float_scale := s.house_float / 100000.0;                    -- grows with the float
  -- Taper: sqrt so early depletion barely stings, late depletion bites hard.
  match_pct   := s.base_match_pct * sqrt(frac) * float_scale;
  cap         := s.base_cap * float_scale * (0.25 + 0.75 * frac);
  raw         := least(p_deposit * match_pct, cap);
  return greatest(0, floor(least(raw, remaining)));            -- never exceed budget
end; $$;

-- Compute + grant the match atomically on a confirmed deposit. Idempotent per
-- payment via source_ref ('deposit:<payTxId>').
create or replace function grant_deposit_match(p_user uuid, p_deposit numeric, p_source_ref text)
returns numeric language plpgsql security definer set search_path = public as $$
declare amt numeric;
begin
  amt := bonus_quote(p_deposit);
  if amt <= 0 then return 0; end if;
  return grant_bonus(p_user, 'deposit_match', amt, p_source_ref);
end; $$;

-- ----------------------------------------------------------------------------
-- 8. SIGN-UP FREE CREDIT — luck-weighted 80%→100 / 15%→250 / 5%→500 (cap 500)
-- ----------------------------------------------------------------------------
create or replace function grant_signup_bonus(p_user uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare s bonus_settings; r numeric; amt numeric;
begin
  -- Once per player.
  if exists (select 1 from bonus_grants where user_id = p_user and type = 'signup') then
    return 0;
  end if;
  select * into s from bonus_settings where id;
  r   := random();
  amt := case when r < 0.80 then 100 when r < 0.95 then 250 else 500 end;
  amt := least(amt, s.signup_max);
  return grant_bonus(p_user, 'signup', amt, 'signup:' || p_user::text);
end; $$;

-- ----------------------------------------------------------------------------
-- 9. WALLET: BET (real-first funding + wagering tracking + auto-convert)
-- ----------------------------------------------------------------------------
-- Debits REAL first, then bonus. Every FCFA staked counts toward the active
-- grants' 3x targets (oldest first); a grant that clears its target CONVERTS —
-- its locked bonus becomes withdrawable real cash. Bets that touch real money
-- arm the withdrawal gate (real_bet_count). Enforces max-bet-while-bonus as the
-- authoritative backstop. Returns the fresh wallet snapshot as json.
create or replace function wallet_bet(p_user uuid, p_amount numeric)
returns json language plpgsql security definer set search_path = public as $$
declare s bonus_settings; p profiles%rowtype; real_use numeric; bonus_use numeric;
        remaining_wager numeric; g record; applied numeric; c numeric; has_active boolean;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'invalid_amount'; end if;
  select * into s from bonus_settings where id;

  select exists(select 1 from bonus_grants where user_id = p_user and status = 'active')
    into has_active;
  if has_active and p_amount > s.max_bet_while_bonus then
    raise exception 'max_bet_while_bonus_%', s.max_bet_while_bonus;
  end if;

  select * into p from profiles where id = p_user for update;
  if p.balance < p_amount then raise exception 'insufficient_funds'; end if;

  real_use  := least(p_amount, p.real_balance);
  bonus_use := p_amount - real_use;

  update profiles
     set real_balance   = real_balance - real_use,
         bonus_balance  = bonus_balance - bonus_use,
         balance        = balance - p_amount,
         real_bet_count = real_bet_count + (case when real_use > 0 then 1 else 0 end)
   where id = p_user;

  insert into transactions(user_id, type, amount, balance_after, ref)
    select p_user, 'bet', -p_amount, balance, null from profiles where id = p_user;

  -- Apply the stake toward wagering, oldest active grant first; convert on clear.
  remaining_wager := p_amount;
  for g in select * from bonus_grants
             where user_id = p_user and status = 'active' order by created_at, id loop
    exit when remaining_wager <= 0;
    applied := least(g.wagering_required - g.wagered, remaining_wager);
    update bonus_grants set wagered = wagered + applied where id = g.id;
    remaining_wager := remaining_wager - applied;
    if g.wagered + applied >= g.wagering_required then
      -- Convert: the locked bonus becomes real, withdrawable cash.
      select least(g.amount, bonus_balance) into c from profiles where id = p_user;
      if c > 0 then
        update profiles set bonus_balance = bonus_balance - c, real_balance = real_balance + c
          where id = p_user;
      end if;
      update bonus_grants set status = 'converted', converted_at = now() where id = g.id;
    end if;
  end loop;

  return bonus_status(p_user);
end; $$;

-- ----------------------------------------------------------------------------
-- 10. WALLET: PAYOUT (winnings are real, withdrawable cash)
-- ----------------------------------------------------------------------------
create or replace function wallet_payout(p_user uuid, p_amount numeric)
returns json language plpgsql security definer set search_path = public as $$
begin
  if p_amount is null or p_amount < 0 then raise exception 'invalid_amount'; end if;
  if p_amount > 0 then
    update profiles set real_balance = real_balance + p_amount, balance = balance + p_amount
      where id = p_user;
    insert into transactions(user_id, type, amount, balance_after, ref)
      select p_user, 'payout', p_amount, balance, null from profiles where id = p_user;
  end if;
  return bonus_status(p_user);
end; $$;

-- ----------------------------------------------------------------------------
-- 11. WITHDRAWAL GATE (≥1 real bet, forfeit unwagered bonus)
-- ----------------------------------------------------------------------------
-- Called before any withdrawal debit. Rejects a player who never staked real
-- money (bonus-abuse guard), then FORFEITS every still-active bonus — the locked
-- pool is wiped and drops out of the balance. What remains (real_balance) is the
-- only thing a payout may touch. Returns { forfeited, real_balance }.
create or replace function prepare_withdrawal(p_user uuid)
returns json language plpgsql security definer set search_path = public as $$
declare forfeited numeric; p profiles%rowtype;
begin
  select * into p from profiles where id = p_user for update;
  if p.real_bet_count < 1 then
    raise exception 'no_real_bet';
  end if;

  forfeited := p.bonus_balance;
  if forfeited > 0 then
    update profiles
       set bonus_balance = 0,
           balance       = balance - forfeited
     where id = p_user;
    update bonus_grants set status = 'forfeited', forfeited_at = now()
      where user_id = p_user and status = 'active';
    insert into transactions(user_id, type, amount, balance_after, ref)
      select p_user, 'bonus_forfeit', -forfeited, balance, null from profiles where id = p_user;
  end if;

  return json_build_object(
    'forfeited', forfeited,
    'real_balance', (select real_balance from profiles where id = p_user)
  );
end; $$;

-- ----------------------------------------------------------------------------
-- 12. CLIENT STATUS summary
-- ----------------------------------------------------------------------------
-- Client-facing summary (auth.uid()): balances + wagering progress ONLY. It
-- deliberately EXCLUDES the daily budget and taper knobs so the hidden pricing
-- function is never leaked to a player.
create or replace function my_bonus_summary()
returns json language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  return bonus_status(auth.uid());
end; $$;

-- ----------------------------------------------------------------------------
-- 13. adjust_balance() — keep REAL and total in lock-step
-- ----------------------------------------------------------------------------
-- Redefined so deposits/withdrawals/refunds move WITHDRAWABLE cash: real_balance
-- and balance change together, bonus_balance is untouched. (Bets and payouts now
-- flow through wallet_bet / wallet_payout above.) The invariant
-- balance = real_balance + bonus_balance is preserved.
create or replace function adjust_balance(p_user uuid, p_delta numeric, p_type text, p_ref text default null)
returns numeric language plpgsql security definer set search_path = public as $$
declare new_balance numeric;
begin
  update profiles
     set real_balance = real_balance + p_delta,
         balance      = balance + p_delta
   where id = p_user
     and real_balance + p_delta >= 0
     and balance + p_delta >= 0
   returning balance into new_balance;
  if new_balance is null then
    raise exception 'insufficient_funds';
  end if;
  insert into transactions(user_id, type, amount, balance_after, ref)
    values (p_user, p_type, p_delta, new_balance, p_ref);
  return new_balance;
end; $$;

-- ----------------------------------------------------------------------------
-- 14. RLS + GRANTS
-- ----------------------------------------------------------------------------
alter table bonus_grants   enable row level security;
alter table bonus_budget   enable row level security;
alter table bonus_settings enable row level security;

-- Players may READ their own grants (progress UI). No write policy — grants move
-- only through the service-role functions above.
create policy "bonus_grants: read own" on bonus_grants for select using (auth.uid() = user_id);

-- bonus_budget & bonus_settings intentionally have NO policy: RLS-on with no
-- policy denies every client read/write. The hidden taper + daily budget are
-- reachable only via the service role (which bypasses RLS). Never disclosed.

-- Lock the sensitive money functions to the service role only; clients get the
-- non-sensitive summary. (service_role bypasses RLS and keeps execute.)
revoke execute on function grant_bonus(uuid, text, numeric, text)      from public, anon, authenticated;
revoke execute on function grant_deposit_match(uuid, numeric, text)    from public, anon, authenticated;
revoke execute on function grant_signup_bonus(uuid)                    from public, anon, authenticated;
revoke execute on function bonus_quote(numeric)                        from public, anon, authenticated;
revoke execute on function bonus_budget_remaining()                    from public, anon, authenticated;
revoke execute on function _bonus_charge_budget(numeric)               from public, anon, authenticated;
revoke execute on function wallet_bet(uuid, numeric)                   from public, anon, authenticated;
revoke execute on function wallet_payout(uuid, numeric)                from public, anon, authenticated;
revoke execute on function prepare_withdrawal(uuid)                    from public, anon, authenticated;
revoke execute on function bonus_status(uuid)                          from public, anon, authenticated;

-- Revoking from public also drops service_role's implicit grant, so hand the
-- server-only functions back to service_role explicitly (the game-server wallet +
-- the payment routes call these through the service-role admin client).
grant execute on function grant_bonus(uuid, text, numeric, text)   to service_role;
grant execute on function grant_deposit_match(uuid, numeric, text) to service_role;
grant execute on function grant_signup_bonus(uuid)                 to service_role;
grant execute on function bonus_quote(numeric)                     to service_role;
grant execute on function bonus_budget_remaining()                 to service_role;
grant execute on function _bonus_charge_budget(numeric)            to service_role;
grant execute on function wallet_bet(uuid, numeric)                to service_role;
grant execute on function wallet_payout(uuid, numeric)             to service_role;
grant execute on function prepare_withdrawal(uuid)                 to service_role;
grant execute on function bonus_status(uuid)                       to service_role;

grant execute on function my_bonus_summary() to authenticated;

-- ----------------------------------------------------------------------------
-- 15. SIGN-UP HOOK — auto-grant the luck credit when a profile is born
-- ----------------------------------------------------------------------------
-- Extends the existing handle_new_user() so every new player receives their
-- luck-weighted free credit (budget-guarded, so a depleted day simply grants 0).
create or replace function handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, email)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'username', split_part(new.email,'@',1)),
          new.email)
  on conflict (id) do nothing;
  perform grant_signup_bonus(new.id);
  return new;
end; $$;

-- ============================================================================
-- Money can only enter play through grant_*(); can only become withdrawable by
-- clearing 3x wagering (wallet_bet auto-convert) or is forfeited at withdrawal.
-- The float is protected by a hard, auto-pausing 5%/day budget. Nothing here can
-- write a balance directly, and the hidden taper never leaves the server.
-- ============================================================================
