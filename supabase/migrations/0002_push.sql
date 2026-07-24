-- ============================================================================
-- PillarPayout — Web push notifications (promos / bonuses / "come play" nudges)
-- push_subscriptions : one row per browser/device Web Push endpoint.
-- notifications      : in-app inbox mirror of every push we send.
-- Both are per-user and RLS-protected (users read only their own rows). Writes
-- happen through the service_role key in /api/push/* (bypasses RLS).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PUSH SUBSCRIPTIONS
-- ----------------------------------------------------------------------------
create table if not exists push_subscriptions (
  id         bigserial primary key,
  user_id    uuid not null references profiles(id) on delete cascade,
  endpoint   text unique not null,          -- push service URL (dedupe key)
  p256dh     text not null,                 -- client public key (base64url)
  auth       text not null,                 -- client auth secret (base64url)
  user_agent text,
  created_at timestamptz default now()
);
create index if not exists idx_push_subs_user on push_subscriptions(user_id);

-- ----------------------------------------------------------------------------
-- NOTIFICATIONS (in-app inbox)
-- ----------------------------------------------------------------------------
create table if not exists notifications (
  id         bigserial primary key,
  user_id    uuid not null references profiles(id) on delete cascade,
  title      text not null,
  body       text,
  url        text,
  read       boolean not null default false,
  created_at timestamptz default now()
);
create index if not exists idx_notifs_user on notifications(user_id, created_at desc);

-- ----------------------------------------------------------------------------
-- ROW LEVEL SECURITY — users read (and manage) only their own rows.
-- ----------------------------------------------------------------------------
alter table push_subscriptions enable row level security;
alter table notifications      enable row level security;

create policy "push_subs: read own"   on push_subscriptions for select using (auth.uid() = user_id);
create policy "push_subs: insert own" on push_subscriptions for insert with check (auth.uid() = user_id);
create policy "push_subs: delete own" on push_subscriptions for delete using (auth.uid() = user_id);

create policy "notifs: read own"   on notifications for select using (auth.uid() = user_id);
create policy "notifs: update own" on notifications for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- NOTE: /api/push/subscribe and /api/push/send use the service_role key (bypasses
-- RLS) to insert subscriptions and fan out notifications. Sending is admin-gated
-- in the route; clients can only ever read/manage their own rows.
