# Referral anti-abuse & fraud guards

The referral / ambassador programme pays real FCFA. The obvious attack is one
person farming their own bonus with a swarm of throwaway accounts on the same
phone or the same connection. These guards make that unprofitable while leaving
honest referrals untouched.

**Golden rule:** no money is ever written by these guards. A bonus only ever
reaches a balance through the game-server's `adjust_balance()` SECURITY DEFINER
RPC, and only after the gates below pass.

---

## Where it lives

| Concern | File |
| --- | --- |
| Server logic (capture, verdict, gates) | `apps/web/lib/fraud.js` |
| Referral apply + stats endpoint | `apps/web/app/api/referral/route.js` |
| Fingerprint ingest endpoint | `apps/web/app/api/fraud/signal/route.js` |
| Client fingerprint + bridge | `apps/web/lib/fingerprint.js` |
| DB storage + money RPCs | `supabase/migrations/0003_referral_fraud.sql` |
| Wiring (signup/login/bet) | `apps/web/app/auth/page.jsx`, `apps/web/hooks/useGame.js` |

---

## The fingerprint

The client (`lib/fingerprint.js`) builds a **stable device hash** from signals
that don't change between sessions — user-agent, platform, languages, screen
geometry, pixel ratio, timezone, CPU/RAM class, and a tiny canvas render. It is
SHA-256'd **on the device** and cached in `localStorage`, so the same phone
yields the same token every time.

It is reported to `POST /api/fraud/signal` (Bearer token) on **signup**,
**login** and the **first real bet** of a session. The server attaches the
**request IP** (server-observed, so the body can't spoof it) and stores a
**peppered, one-way** row in `device_signals`.

- Raw IP / UA / fingerprint are **never** stored — only equality tokens.
- The server re-hashes the client fingerprint with a secret **pepper**
  (`FRAUD_HASH_SECRET`) so a leaked DB can't be brute-forced back to an IP.
- `device_signals` is RLS-locked: a user can read only their own rows; writes
  happen with the service-role key.

## The verdict — `evaluateReferral()`

When a code is applied (`POST /api/referral`), the new player's fingerprint is
cross-checked against the referrer's history. Outcome is one of three:

| Decision | Meaning |
| --- | --- |
| `allow` | Link it, let it qualify normally. |
| `flag`  | Link it (the graph stays honest) but it can **never auto-pay** — a human must clear the flag. |
| `block` | Refuse the link. Logged to `admin_logs` as `referral_blocked`. |

Signals and their default severity:

| Signal | Trigger | Default |
| --- | --- | --- |
| `self_referral` | Referrer == referred, or own code | **block** |
| `same_device` | Referrer & referred share a device hash | **block** |
| `device_multi` | Device tied to more accounts than `maxAccountsPerDevice` | **block** |
| `same_ip` | Referrer & referred share the exact IP hash | **block** (configurable) |
| `same_subnet` | Shared /24 (v4) or /48 (v6) | flag |
| `ip_multi` | IP tied to more than `maxAccountsPerIp` accounts in the window | flag |

**Why device > IP.** A shared device is near-conclusive evidence of one human
wearing many accounts, so it hard-blocks. IPs are noisier: households,
cyber-cafés and — critically for Cameroon — mobile CGNAT make one IP legitimately
shared by many real people. Exact same-IP is blocked by default (per spec) but
can be softened to a flag via `FRAUD_SAME_IP_MODE=flag` for heavy-NAT markets;
subnet and IP-farm signals are only ever flags.

Rejection messages are intentionally vague ("cannot be validated on this
device / from this connection") so we don't hand fraudsters a map of which
signal tripped.

## The gates — min-wager, then delayed payout

Even a clean referral doesn't pay instantly:

1. **Min-wager gate.** The referral stays `pending` with `reward_amount = 0`
   until the **referred player's cumulative wager** (sum of settled `bets.amount`)
   reaches `min_wager_required` (locked in at apply time from `REFERRAL_MIN_WAGER`,
   default **2 000 FCFA**). `qualify_referral()` enforces this and, on success,
   sets `status = 'qualified'`, `reward_amount`, and `reward_unlock_at = now() + delay`.
   A **flagged** row is never auto-qualified.

2. **Delayed-payout window.** Once qualified, the bonus is payable only **after**
   `reward_unlock_at` (`REFERRAL_PAYOUT_DELAY_MS`, default **72 h**). This blocks
   farm-and-run and leaves a review/chargeback window. `pay_referral()` (or the
   `pay_due_referrals()` sweep) then credits the referrer via `adjust_balance()`
   and sets `status = 'paid'`. It is idempotent (never pays twice) and refuses
   flagged rows.

State machine: `pending → qualified → paid` (a `flagged` row halts at the point
it was flagged until reviewed).

## Configuration (env — all optional, sane defaults)

| Var | Default | Meaning |
| --- | --- | --- |
| `FRAUD_HASH_SECRET` | *(empty)* | Pepper for fingerprint hashes. **Set in production.** |
| `REFERRAL_MIN_WAGER` | `2000` | FCFA the referred must wager to qualify a referral. |
| `REFERRAL_BONUS` | `500` | FCFA paid to the referrer on qualification. |
| `REFERRAL_PAYOUT_DELAY_MS` | `259200000` (72 h) | Delay after qualification before payout. |
| `FRAUD_MAX_ACCOUNTS_PER_DEVICE` | `1` | Accounts per device before a referral is blocked. |
| `FRAUD_MAX_ACCOUNTS_PER_IP` | `3` | Accounts per IP (in window) before a referral is flagged. |
| `FRAUD_IP_WINDOW_MS` | `2592000000` (30 d) | Window for the IP account count. |
| `FRAUD_SAME_IP_MODE` | `block` | `block` \| `flag` \| `off` for exact same-IP collisions. |

The bonus / delay defaults passed to `qualify_referral()` are duplicated in SQL —
keep them in sync with the env values, or pass them explicitly from the caller.

## Operational notes

- **Apply the migration.** `supabase/migrations/0003_referral_fraud.sql` adds
  `device_signals`, the referral fraud columns, and the RPCs. The API routes are
  written to **degrade gracefully** before it's applied (referrals still link;
  fraud columns are skipped) so the app never breaks mid-rollout.
- **Wire the payout job.** `qualify_referral(referred_id, bonus, delay)` should be
  called after each settle (game-server) or on a cron; `pay_due_referrals()` on a
  cron (e.g. hourly) to release matured bonuses.
- **Review flagged rows.** `GET /api/referral` returns `stats.flagged` and
  `stats.locked`; blocked attempts land in `admin_logs` as `referral_blocked`.
