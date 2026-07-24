-- ============================================================================
-- PillarPayout — Responsible gaming (LEGAL REQUIREMENT)
-- player_limits    : per-user self-imposed limits (deposit / loss / session) and
--                    the reality-check interval. NULL on any column = no limit set.
-- self_exclusions  : per-user cool-off / self-exclusion. `until` NULL + permanent
--                    when the exclusion never expires.
--
-- Both are per-user and RLS-protected: a signed-in user reads and creates ONLY
-- their own rows. Two deliberate omissions:
--   • self_exclusions has NO client update/delete policy — an active exclusion
--     must not be liftable by the player before it expires (enforced server-side).
--   • Neither table touches `profiles.balance`; setting a limit is never a money
--     mutation. Enforcement (blocking a deposit/bet that breaches a limit, or a
--     login during an active exclusion) is applied server-side in /api/payments/*
--     and the game-server via the service_role key — see TODO markers below.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PLAYER LIMITS  (one row per user; upserted through /api/limits)
-- ----------------------------------------------------------------------------
create table if not exists player_limits (
  user_id               uuid primary key references profiles(id) on delete cascade,
  daily_deposit_limit   numeric(15,2) check (daily_deposit_limit is null or daily_deposit_limit >= 0),
  daily_loss_limit      numeric(15,2) check (daily_loss_limit    is null or daily_loss_limit    >= 0),
  session_minutes       integer       check (session_minutes       is null or session_minutes       > 0),
  reality_check_minutes integer       check (reality_check_minutes is null or reality_check_minutes > 0),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create trigger trg_player_limits_updated before update on player_limits
  for each row execute function set_updated_at();

-- ----------------------------------------------------------------------------
-- SELF-EXCLUSIONS  (one active record per user; created through /api/limits)
-- ----------------------------------------------------------------------------
create table if not exists self_exclusions (
  user_id    uuid primary key references profiles(id) on delete cascade,
  until      timestamptz,                       -- NULL when permanent
  permanent  boolean not null default false,
  reason     text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- a record is either permanent, or has an expiry — never neither
  constraint self_exclusion_shape check (permanent or until is not null)
);
create trigger trg_self_exclusions_updated before update on self_exclusions
  for each row execute function set_updated_at();

-- Fast "is this user currently excluded?" lookup for server-side enforcement.
create index if not exists idx_self_excl_active on self_exclusions(user_id, until);

-- ----------------------------------------------------------------------------
-- ROW LEVEL SECURITY
-- ----------------------------------------------------------------------------
alter table player_limits    enable row level security;
alter table self_exclusions  enable row level security;

-- Limits: the player fully owns them (read / create / adjust).
create policy "limits: read own"   on player_limits for select using (auth.uid() = user_id);
create policy "limits: insert own" on player_limits for insert with check (auth.uid() = user_id);
create policy "limits: update own" on player_limits for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Exclusions: read + create own only. NO update/delete policy on purpose — the
-- player cannot shorten or cancel an active exclusion. The /api/limits route
-- (service_role) is the sole path that may extend/replace one, and it refuses to
-- weaken an exclusion that is still in force.
create policy "excl: read own"   on self_exclusions for select using (auth.uid() = user_id);
create policy "excl: insert own" on self_exclusions for insert with check (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- ENFORCEMENT HOOKS (server-side, service_role) — implemented outside this file:
--   TODO(deposit): in /api/payments/deposit, reject when the sum of today's
--     confirmed deposits + this one would exceed player_limits.daily_deposit_limit.
--   TODO(loss):    in the game-server settle path, block new bets once today's net
--     loss reaches player_limits.daily_loss_limit.
--   TODO(session): surface player_limits.session_minutes to /play so the client can
--     prompt a break; the reality_check_minutes drives the in-game reality-check.
--   TODO(exclude): gate auth/deposit/bet when a self_exclusions row is active
--     (permanent, or until > now()).
-- These are policy checks, never balance writes — money still moves only through
-- adjust_balance().
-- ============================================================================
