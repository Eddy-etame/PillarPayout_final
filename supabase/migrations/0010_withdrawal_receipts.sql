-- ============================================================================
-- PillarPayout — 0010 WITHDRAWAL RECEIPTS (the distributed proof)
--
-- A player who has been PAID is the only credible witness this product has.
-- This migration gives that witness something to hold: a receipt with an opaque
-- reference, the date, the DURATION of the payout, and a verification key that
-- anybody — including someone with no account — can check.
--
-- ----------------------------------------------------------------------------
-- THE EXPOSURE RULE — read this before adding a single column below.
-- ----------------------------------------------------------------------------
-- WE PUBLISH TIMES AND COUNTS. WE NEVER PUBLISH AMOUNTS.
--
-- PillarPayout operates PRE-LICENCE in Cameroon. A public, dated surface that
-- states how much player money moves through us is (a) documentary evidence of
-- unlicensed gaming activity, (b) a volunteered taxable base, (c) a public
-- signal of how thin the float is, and (d) a ratchet — once you publish a
-- number every month, the month you stop is itself the announcement.
--
-- Durations, percentiles and counts of completed withdrawals are safe: they
-- answer "do they pay, and how fast" without answering "how much do they hold".
--
-- So this table is designed so the rule cannot be broken by accident later:
--
--   `withdrawal_receipts` HAS NO AMOUNT COLUMN, and must never gain one.
--   It holds timestamps and an opaque reference. Nothing else. There is no
--   `amount`, no `balance`, no `fee`, no `currency`, no join key to a money
--   column other than tx_id (which is server-side only, never published).
--
-- A future contributor who writes `select('*')` in the public endpoint STILL
-- cannot leak a franc, because the franc is not in the row. That is the point:
-- structural impossibility, not a careful SELECT list that one refactor
-- forgets. The `withdrawal_receipt_check` view below narrows it further — it
-- drops even the user_id — and IS the only relation the public verifier reads.
--
-- If you ever need an amount for ops, read `payment_transactions` server-side
-- with the service role. Never from here, never from the public route.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) RECEIPTS — one row per COMPLETED withdrawal, issued at completion time.
--
--    `ref` is opaque (HMAC-derived in lib/receipt.js, base32, e.g. PP-4KD9F2X7).
--    It is deliberately NOT the payment_transactions id: a sequential id printed
--    on a shared document publishes our transaction VOLUME to anyone who
--    collects two screenshots, and volume is one subtraction away from an
--    amount estimate. Opaque refs also make the public verifier un-enumerable.
--
--    `requested_at` / `completed_at` are FROZEN copies of the payment row's
--    timestamps, taken at completion. They are copied rather than joined on
--    purpose: payment_transactions.updated_at is moved by a trigger on EVERY
--    later write (an ops note, a metadata patch), which would silently rewrite
--    the duration printed on a receipt a player already shared. A receipt is a
--    statement about a moment; it must not drift after it is issued.
-- ----------------------------------------------------------------------------
create table if not exists withdrawal_receipts (
  ref          text primary key,
  tx_id        bigint not null unique references payment_transactions(id) on delete cascade,
  user_id      uuid   not null references profiles(id) on delete cascade,
  requested_at timestamptz not null,
  completed_at timestamptz not null,
  issued_at    timestamptz not null default now()
  -- NO amount column. NO balance column. See THE EXPOSURE RULE above.
);

create index if not exists idx_wreceipt_user on withdrawal_receipts(user_id, completed_at desc);

alter table withdrawal_receipts enable row level security;

-- A player may read their OWN receipts (that is the list in /wallet). Nobody
-- writes from a client session: receipts are issued server-side by
-- lib/payments/settle.completeWithdrawal() with the service_role key.
drop policy if exists "wreceipt: read own" on withdrawal_receipts;
create policy "wreceipt: read own" on withdrawal_receipts
  for select using (auth.uid() = user_id);

revoke insert, update, delete on withdrawal_receipts from anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2) THE PUBLIC CHECK SURFACE — the only relation /api/receipt/verify reads.
--
--    Three columns: the opaque reference and the two timestamps. No user_id, so
--    a verified receipt can never be turned into "who". No amount, so it can
--    never be turned into "how much". A `select *` here is safe by construction.
--
--    Not granted to anon/authenticated: the verifier runs server-side with the
--    service role and answers only when the request already carries a valid
--    HMAC key, so the view is never exposed for bulk reads.
-- ----------------------------------------------------------------------------
create or replace view withdrawal_receipt_check as
  select ref, requested_at, completed_at
    from withdrawal_receipts;

revoke all on withdrawal_receipt_check from public, anon, authenticated;
grant select on withdrawal_receipt_check to service_role;

-- ============================================================================
-- After this migration:
--   completeWithdrawal() → issues a receipt row (timestamps frozen)
--   POST /api/receipt/mint   → owner-only, returns ref + key
--   GET  /api/receipt/verify → public, returns valid + duration ONLY
-- Nothing here credits, debits, or exposes money.
-- ============================================================================
