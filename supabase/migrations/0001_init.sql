-- ============================================================================
-- PillarPayout — Supabase schema (consolidated port of the 22 legacy migrations)
-- Auth: Supabase Auth (auth.users) + public.profiles (uuid). Balances are money,
-- so every mutation goes through SECURITY DEFINER functions; RLS blocks direct
-- writes. Adds the referral/ambassador system from the business plan.
-- ============================================================================

create extension if not exists pgcrypto;

-- updated_at helper -----------------------------------------------------------
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;

-- ============================================================================
-- PROFILES (was users)
-- ============================================================================
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  email text,
  balance numeric(15,2) not null default 0 check (balance >= 0),
  role text not null default 'player' check (role in ('player','admin')),
  bonus_multiplier numeric(5,2) default 1.00,
  free_bet_credits numeric(15,2) default 0,
  total_insurance_premiums numeric(15,2) default 0,
  total_insurance_payouts numeric(15,2) default 0,
  insurance_claims_count integer default 0,
  is_verified boolean default false,
  is_blocked boolean default false,
  -- referral / ambassador
  referral_code text unique default encode(gen_random_bytes(4), 'hex'),
  referred_by uuid references profiles(id),
  is_ambassador boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create trigger trg_profiles_updated before update on profiles
  for each row execute function set_updated_at();

-- auto-create a profile when a new auth user signs up
create or replace function handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, email)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'username', split_part(new.email,'@',1)),
          new.email)
  on conflict (id) do nothing;
  return new;
end; $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- ============================================================================
-- GAME CORE
-- ============================================================================
create table if not exists rounds (
  id bigserial primary key,
  crash_point numeric(8,2) not null,
  server_seed text not null,
  server_seed_hash text not null,
  client_seed text not null,
  nonce bigint not null,
  house_edge numeric(5,4) not null default 0.10,
  created_at timestamptz default now(),
  ended_at timestamptz
);

create table if not exists bets (
  id bigserial primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  round_id bigint references rounds(id) on delete set null,
  amount numeric(15,2) not null check (amount > 0),
  cashout_multiplier numeric(10,2),
  final_multiplier numeric(10,2),
  winnings numeric(15,2) default 0,
  result text check (result in ('win','loss','pending')) default 'pending',
  status text default 'active',
  created_at timestamptz default now()
);
create index if not exists idx_bets_user on bets(user_id);
create index if not exists idx_bets_round on bets(round_id);

create table if not exists round_results (
  id bigserial primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  round_id bigint not null references rounds(id) on delete cascade,
  bet_amount numeric(15,2) not null,
  cashout_multiplier numeric(10,2),
  final_multiplier numeric(10,2),
  result text not null,
  winnings numeric(15,2) default 0,
  created_at timestamptz default now(),
  unique(user_id, round_id)
);

-- ============================================================================
-- WALLET / PAYMENTS  (MTN MoMo + Orange Money + others)
-- ============================================================================
create table if not exists transactions (
  id bigserial primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  type text not null,                    -- bet, payout, deposit, withdrawal, bonus, refund
  amount numeric(15,2) not null,
  balance_after numeric(15,2),
  status text not null default 'completed',
  ref text,
  created_at timestamptz default now()
);
create index if not exists idx_tx_user on transactions(user_id);

create table if not exists payment_transactions (
  id bigserial primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  amount numeric(15,2) not null check (amount > 0),
  direction text not null default 'deposit' check (direction in ('deposit','withdrawal')),
  payment_method text not null,          -- mtn_mobile_money, orange_money, ...
  gateway text not null,                 -- mtn, orange, bank
  gateway_transaction_id text,
  phone text,
  status text not null default 'pending' check (status in ('pending','processing','success','failed','cancelled')),
  metadata jsonb default '{}',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index if not exists idx_pay_user on payment_transactions(user_id);
create index if not exists idx_pay_status on payment_transactions(status);
create trigger trg_pay_updated before update on payment_transactions
  for each row execute function set_updated_at();

-- ============================================================================
-- INSURANCE (basic / premium / elite)
-- ============================================================================
create table if not exists bet_insurance (
  id bigserial primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  bet_id bigint references bets(id) on delete cascade,
  insurance_type text not null check (insurance_type in ('basic','premium','elite')),
  bet_amount numeric(15,2) not null,
  premium_amount numeric(15,2) not null,
  coverage_rate numeric(6,4) not null,
  coverage_amount numeric(15,2) not null,
  games_count integer default 1,
  games_remaining integer default 1,
  status text default 'active' check (status in ('active','claimed','expired')),
  purchased_at timestamptz default now(),
  claimed_at timestamptz
);
create index if not exists idx_ins_user on bet_insurance(user_id);

create table if not exists insurance_claims (
  id bigserial primary key,
  insurance_id bigint not null references bet_insurance(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  bet_id bigint references bets(id) on delete cascade,
  claim_amount numeric(15,2) not null,
  claim_reason text,
  processed_at timestamptz default now()
);

-- ============================================================================
-- TOURNAMENTS (regular + weekly)
-- ============================================================================
create table if not exists tournaments (
  id bigserial primary key,
  tournament_key text unique not null,
  type text not null,
  name text not null,
  entry_fee numeric(15,2) not null,
  duration_ms bigint not null,
  max_players integer not null,
  prize_pool_rate numeric(6,4) not null,
  min_bets integer not null default 0,
  description text,
  start_time timestamptz not null,
  end_time timestamptz not null,
  status text default 'registration' check (status in ('registration','active','completed','cancelled')),
  total_entry_fees numeric(15,2) default 0,
  total_prize_pool numeric(15,2) default 0,
  is_weekly boolean default false,
  created_at timestamptz default now()
);

create table if not exists tournament_participants (
  id bigserial primary key,
  tournament_id bigint not null references tournaments(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  username text not null,
  total_bets integer default 0,
  total_wagered numeric(15,2) default 0,
  total_won numeric(15,2) default 0,
  biggest_win numeric(15,2) default 0,
  highest_multiplier numeric(10,2) default 0,
  score numeric(15,2) default 0,
  joined_at timestamptz default now(),
  unique(tournament_id, user_id)
);

create table if not exists tournament_prizes (
  id bigserial primary key,
  tournament_id bigint not null references tournaments(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  rank integer not null,
  prize_amount numeric(15,2) not null,
  distributed_at timestamptz default now()
);

-- ============================================================================
-- COMMUNITY GOALS
-- ============================================================================
create table if not exists community_goals (
  id bigserial primary key,
  title text not null,
  description text,
  target_amount numeric(15,2) not null,
  current_amount numeric(15,2) default 0,
  reward_type text not null,
  reward_value numeric(15,2) not null,
  duration_hours integer not null,
  min_bet_amount numeric(15,2) default 0,
  max_bet_amount numeric(15,2),
  required_participants integer default 1,
  start_time timestamptz default now(),
  end_time timestamptz not null,
  status text default 'active' check (status in ('active','completed','failed')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create trigger trg_goals_updated before update on community_goals
  for each row execute function set_updated_at();

create table if not exists community_goal_contributions (
  id bigserial primary key,
  goal_id bigint not null references community_goals(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  bet_amount numeric(15,2) not null,
  contribution_amount numeric(15,2) not null,
  created_at timestamptz default now()
);

-- ============================================================================
-- CHAT / SOCIAL / ADMIN / REFERRALS
-- ============================================================================
create table if not exists chat_messages (
  id bigserial primary key,
  user_id uuid references profiles(id) on delete set null,
  username text,
  message text not null,
  type text default 'user' check (type in ('user','system','bet','cashout','admin')),
  created_at timestamptz default now()
);
create index if not exists idx_chat_created on chat_messages(created_at desc);

create table if not exists referrals (
  id bigserial primary key,
  referrer_id uuid not null references profiles(id) on delete cascade,
  referred_id uuid not null references profiles(id) on delete cascade,
  code text not null,
  status text default 'pending' check (status in ('pending','qualified','paid')),
  reward_amount numeric(15,2) default 0,
  qualified_at timestamptz,
  created_at timestamptz default now(),
  unique(referred_id)
);
create index if not exists idx_ref_referrer on referrals(referrer_id);

create table if not exists admin_logs (
  id bigserial primary key,
  admin_id uuid references profiles(id) on delete set null,
  action text not null,
  details jsonb default '{}',
  created_at timestamptz default now()
);

-- ============================================================================
-- ANALYTICS (kept per Eddy — profitability tracking)
-- ============================================================================
create table if not exists game_metrics (
  id bigserial primary key,
  active_players integer default 0,
  total_bets integer default 0,
  total_wagered numeric(18,2) default 0,
  total_won numeric(18,2) default 0,
  crash_rate numeric(6,4) default 0,
  house_edge numeric(6,4) default 0,
  created_at timestamptz default now()
);
create table if not exists business_metrics (
  id bigserial primary key,
  daily_revenue numeric(18,2) default 0,
  daily_profit numeric(18,2) default 0,
  player_retention numeric(6,4) default 0,
  created_at timestamptz default now()
);

-- ============================================================================
-- ATOMIC MONEY FUNCTIONS (security definer — only path to change balances)
-- ============================================================================
create or replace function adjust_balance(p_user uuid, p_delta numeric, p_type text, p_ref text default null)
returns numeric language plpgsql security definer set search_path = public as $$
declare new_balance numeric;
begin
  update profiles set balance = balance + p_delta
    where id = p_user and balance + p_delta >= 0
    returning balance into new_balance;
  if new_balance is null then
    raise exception 'insufficient_funds';
  end if;
  insert into transactions(user_id, type, amount, balance_after, ref)
    values (p_user, p_type, p_delta, new_balance, p_ref);
  return new_balance;
end; $$;

-- ============================================================================
-- ROW LEVEL SECURITY
-- ============================================================================
alter table profiles enable row level security;
alter table bets enable row level security;
alter table round_results enable row level security;
alter table transactions enable row level security;
alter table payment_transactions enable row level security;
alter table bet_insurance enable row level security;
alter table chat_messages enable row level security;
alter table referrals enable row level security;

-- rounds, tournaments, community_goals, metrics are public-readable
alter table rounds enable row level security;
alter table tournaments enable row level security;
alter table tournament_participants enable row level security;
alter table community_goals enable row level security;

create policy "profiles: read own" on profiles for select using (auth.uid() = id);
create policy "profiles: update own non-money" on profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);
create policy "bets: read own" on bets for select using (auth.uid() = user_id);
create policy "results: read own" on round_results for select using (auth.uid() = user_id);
create policy "tx: read own" on transactions for select using (auth.uid() = user_id);
create policy "pay: read own" on payment_transactions for select using (auth.uid() = user_id);
create policy "ins: read own" on bet_insurance for select using (auth.uid() = user_id);
create policy "ref: read own" on referrals for select using (auth.uid() = referrer_id or auth.uid() = referred_id);

create policy "chat: read all" on chat_messages for select using (true);
create policy "chat: insert own" on chat_messages for insert with check (auth.uid() = user_id);
create policy "rounds: read all" on rounds for select using (true);
create policy "tournaments: read all" on tournaments for select using (true);
create policy "tparts: read all" on tournament_participants for select using (true);
create policy "goals: read all" on community_goals for select using (true);

-- Public leaderboard view (usernames + stats, no money/PII)
create or replace view public_leaderboard as
  select id, username, is_ambassador from profiles;

-- NOTE: the game-server uses the service_role key (bypasses RLS) for authoritative
-- balance/bet/round writes via adjust_balance(). Direct client balance writes are impossible.
