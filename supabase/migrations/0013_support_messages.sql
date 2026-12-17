-- 0013 — support_messages: where the /support contact form actually lands.
--
-- The form used to POST to http://localhost:3001 (a backend that never shipped):
-- in production every message died in the visitor's own browser, and the page
-- blamed their connection. /api/support now writes here with the service role.
--
-- Private by construction: RLS on, NO policy, anon/authenticated revoked — only
-- the server (service role) reads or writes. The IP is stored peppered + hashed
-- (abuse throttling only), never in clear.

create table if not exists public.support_messages (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  name        text not null check (char_length(name) between 1 and 80),
  email       text not null check (char_length(email) between 3 and 160),
  message     text not null check (char_length(message) between 5 and 4000),
  user_id     uuid references auth.users (id) on delete set null,
  ip_hash     text,
  status      text not null default 'new' check (status in ('new', 'read', 'closed'))
);

create index if not exists support_messages_created_idx on public.support_messages (created_at desc);

alter table public.support_messages enable row level security;
revoke all on public.support_messages from anon, authenticated;
