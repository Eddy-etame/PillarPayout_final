# PillarPayout — Developer Handover

**Written:** 29 July 2026
**Repo state at handover:** branch `main`, working tree clean
**Live demo:** https://pillarpayout-final.onrender.com (single Render web service)
**Mode:** demo / no real money — `PAYMENTS_MODE=mock`

Welcome. This document is the honest state of the codebase: what works, what is
half-built, and what is actually dangerous. It is ordered by **what to do first**,
not by what is most interesting.

Read §1 and §2 before you write any code. Everything in §3 is a real defect with
a file and a line number.

> **Out of scope for you.** The operating licence, the production domain, and the
> payment-operator credentials are handled by the owner. You will see hooks and
> environment variables for them (`MINAT_LICENCE_REF`, `PAYMENTS_RAIL`,
> `INTOUCH_*`). Leave them alone — build so that filling them in is the only
> remaining step.

---

## 1. What this is, in ten lines

A real-money **crash / multiplier** game (the "Aviator" genre) for Cameroon.
French-first, currency FCFA (XAF). Players bet, a multiplier climbs, and they
must cash out before it crashes. The house edge is 10%, applied by the
provably-fair engine, and the crash point is committed to before the round via
commit–reveal so a player can verify afterwards that we did not move it.

The product's competitive claim is **trust**: every similar site in this market
looked honest until withdrawals stopped. So the codebase takes two rules
seriously, and you should treat both as non-negotiable:

1. **No fabricated data.** No fake players, volumes, winners, or testimonials.
   Honest empty states instead. (§3.2 lists where this is currently violated.)
2. **No outcome manipulation.** The engine must stay genuinely fair. There is no
   per-player or per-round "adjust the result" feature, and there must never be.
   (§3.3 has an important exception you must delete.)

There is also an **exposure rule**: public, unauthenticated surfaces may publish
**times and counts, never amounts** — no balances, totals, revenue, GGR, or the
size of the house float. This is deliberate and load-bearing; see §3.2.

---

## 2. Getting it running

### Stack

| Piece | Where | What it is |
|---|---|---|
| `apps/web` | Next.js 14.2 App Router (JSX, not TS) | the whole site + all API routes |
| `apps/game-server` | Socket.IO | authoritative round engine, wallet, bet/cashout |
| `packages/engine` | plain ESM | provably-fair math (commit–reveal, HMAC-SHA256) |
| `apps/web/server.mjs` | Node | **one process** serving Next **and** Socket.IO on one port |
| Supabase | hosted Postgres + Auth | database, RLS, phone-OTP auth |

npm **workspaces** monorepo. One Render web service runs `server.mjs`; the
browser connects to Socket.IO same-origin (`NEXT_PUBLIC_GAME_URL=""`).

### First run

```bash
npm install
```

Copy the env template and fill in Supabase:

```bash
cp apps/web/.env.local.example apps/web/.env.local
```

> **The template is stale — see §3.5.** It predates several subsystems and its
> `NEXT_PUBLIC_GAME_URL=http://localhost:4000` is wrong for the unified server
> (leave it empty). Use the boot preflight table (below) as the authoritative
> list of variables instead.

Then:

```bash
npm test
```

```bash
npm run dev
```

`npm run dev` and `npm start` both run `apps/web/server.mjs`; `NODE_ENV`
decides dev vs production mode. Migrations in `supabase/migrations/` (`0001`
through `0012`) are **all already applied** to the live project — read them for
the schema, but do not re-run them.

### The boot preflight — read this table every time

`apps/web/lib/preflight.js` runs on every boot, prints a READY/NOT-READY table,
and **in production refuses to bind the port** if a money-critical variable is
missing, naming the exact variable. Money mode is derived, not declared:

```
MONEY MODE = (NODE_ENV=production) AND (PAYMENTS_MODE != 'mock')
```

Marks: `OK` ready · `TODO` needed for real money (does not block a demo) ·
`WARN` works but know about it · `STOP` blocks this boot.

This table is the real checklist. It is verified working — booting with
`NODE_ENV=production` and no `PAYMENTS_MODE` correctly refused to start with 8
blocking items.

### Verified at handover

| Check | Result |
|---|---|
| `npm test` | **100 / 100 pass** |
| `npm run build` | clean, 46 routes |
| Live routes (14 sampled incl. `/`, `/play`, `/wallet`) | all **200** |
| `/api/payouts` (public) | returns times/counts only, no amounts |
| `/api/payments/withdraw`, `/api/kyc` anonymous | **401** |
| Preflight fail-closed in money mode | refuses to boot, 8 items named |

**What is NOT verified:** the money path has never been executed end to end. No
test, script, or harness has ever moved a real balance. That is your first job.

---

## 3. What is left to do

Severity is about **money and trust**, not effort.

### 3.1 — P0 · Money-path holes (do these first)

These are real defects in code that moves money. None of them has a test.

#### (a) BLOCKER — bonus money escapes the 3× wagering rule

**Where:** `supabase/migrations/0004_bonus.sql` — `wallet_bet()` ~line 271,
`wallet_payout()` line 309.

The rule is that `bonus_balance` is locked and non-withdrawable until the player
has wagered 3× the bonus. `wallet_bet()` correctly spends real money first, then
bonus. But `wallet_payout()` credits **100% of every win into `real_balance`**,
regardless of what funded the stake:

```sql
update profiles set real_balance = real_balance + p_amount,
                    balance      = balance + p_amount
 where id = p_user;
```

So a stake paid for out of the **locked** pool pays its winnings into the
**withdrawable** pool. `prepare_withdrawal()` then forfeits the still-active
grant — but by that point `bonus_balance` is already 0, so the forfeit takes
nothing.

Worked exploit, no bug required, just normal play: deposit 1 000 → real 1 000 +
bonus 1 000 (wagering required 3 000). Bet 100 of real money once (this arms
`real_bet_count`, the only withdrawal gate). Bet the 1 000 bonus, win at 2× →
`real_balance` 2 000, `bonus_balance` 0, wagered 1 100 of 3 000. Withdraw 2 000.
The player deposited 1 000 and withdrew 2 000 having wagered a third of the
requirement.

**Fix:** make `wallet_payout()` bonus-aware. Carry the real/bonus funding split
from `wallet_bet()` onto the bet row, then credit each win back in the same
proportion — the bonus-funded share returns to `bonus_balance` and still counts
toward the grant's meter. Only the real-funded share may reach `real_balance`.
Write the test first; this is the one place where an error is a direct cash loss.

#### (b) BLOCKER — features that charge the player and never pay out

Three separate paths debit real money for something that does not exist:

| Feature | Debits | Missing |
|---|---|---|
| Insurance | premium charged (`apps/web/app/api/insurance/route.js`) | no claim path, no payout code anywhere |
| Tournaments | entry fee debited (`apps/web/app/api/tournaments/join/route.js`) | nothing ever writes `tournament_prizes`; prizes never distributed |
| Community goals | pledge debited (`apps/web/app/api/community/contribute/route.js`) | `reward_value` is never paid to anyone |

Taking money for an undelivered product is the most serious category of defect
in this repo, and unlike the others it is not subtle. **Either** build the payout
side of each, **or** disable the three entry points until you do. Do not leave
them collecting money.

#### (c) HIGH — a cashout can succeed for the player and never be credited

Winnings are credited fire-and-forget and the error is swallowed, so the player
is told `ok` whether or not their balance moved. Trace the cashout handler in
`apps/game-server/src/attach.js` into `supabaseWallet.js`. A dropped credit is
invisible to us and looks like theft to the player.

#### (d) HIGH — a withdrawal can be debited and never refunded

Two refusal paths after the debit do not reliably restore the balance, while the
player is told their balance was credited back. Relatedly, `prepare_withdrawal()`
forfeits the bonus **before** those refusal paths can fire, so a refused
withdrawal permanently destroys a bonus the player still owned. See
`apps/web/app/api/payments/withdraw/route.js` with
`apps/web/lib/payments/settle.js`.

#### (e) HIGH — `is_blocked` is not enforced

`apps/web/lib/payments/kyc.js:61` returns `{ ok: true }` **before** it reads
`profiles.is_blocked` at lines 67–73. Because withdrawal relies solely on
`checkKyc` for `account_blocked`, and `KYC_REQUIRED` is `0`, blocking an account
currently does nothing. Move the `is_blocked` check out from behind the
`KYC_REQUIRED` flag — a ban must not depend on a compliance toggle.

#### (f) MEDIUM — no database-level idempotency on the money path

Every dedupe is an application-level conditional `UPDATE`. That is correct-ish
under low concurrency and will eventually double-pay under load or retry storms.
Add real unique constraints on the settlement keys.

#### (g) MEDIUM — the deposit route trusts a client flag

`apps/web/app/api/payments/deposit/route.js:89` forwards `body._simulate`
straight to the provider. The withdraw route already guards this correctly at
line 482 (`process.env.NODE_ENV === 'production' ? undefined : …`). Make deposit
match — a request body must never steer a payment.

### 3.2 — P0 · Fabricated data and exposure

#### (a) HIGH — `/api/admin/analytics` fails **open** with an invented dashboard

`apps/web/app/api/admin/analytics/route.js:1287` returns
`{ success: true, data: demoPayload() }` when Supabase is absent — and that
return sits **above** the only auth check in the file (`requireAdmin`, line
1289). So an unauthenticated caller can receive a fabricated dashboard including
invented player names (`NjombePlays`, `DoualaKing`), invented balances, an
invented 4 200 000 house float and invented revenue.

The POST handler has the same shape at line 1327: it answers
`{ ok: true, demo: true }` to any unauthenticated caller.

**Fix:** both should **503** when Supabase is missing. Never synthesise money
figures, and never answer above the auth gate.

#### (b) HIGH — RLS lets anonymous users read player money data

| Policy | File | Exposes |
|---|---|---|
| `tparts: read all` | `0001_init.sql:349` | every player's `total_wagered`, `total_won`, `biggest_win` **and raw `user_id`** |
| `goal_contribs: read all` | `0005_harden_grants.sql:136` | every contribution amount + contributor `user_id` |
| `public_leaderboard` view | `0001_init.sql:352` | no `security_invoker`, so it bypasses RLS on `profiles` — anon can enumerate every `user_id` |

These directly contradict the exposure rule. Publish aggregates and display
names only; never a `user_id`, never a per-player amount. Add
`with (security_invoker = true)` to the view.

#### (c) The rule, so you can apply it yourself

Public surfaces publish **times and counts, never amounts**. `/api/payouts` is
the reference implementation: `apps/web/app/api/payouts/route.js` has a
`FORBIDDEN_COLUMN` regex that **throws at module load** if a forbidden column is
ever added to its select list. That guard is the defence — do not "fix" it. Copy
the pattern rather than trusting a code review.

### 3.3 — P0 · Delete the crash-point override

`apps/web/app/admin/page.jsx:1105–1133` renders a panel titled **"Forcer un
point de crash"** — a 1–100 input and a "Définir" button calling
`runAction('set_crash_point', …)`, allowlisted at
`apps/web/app/api/admin/analytics/route.js:1306`.

It currently returns 503 because `GAME_ADMIN_URL` is unset, so the backend does
not exist in this repo. **The UI is complete and only the backend is missing** —
which means someone could "finish" it in an afternoon.

Rigging a round in a real-money game is fraud. Delete the panel and the
allowlist entry. The same 503 applies to six other admin game/security controls
that proxy to a `GAME_ADMIN_URL` backend which does not exist — decide whether to
build them or remove the dead UI, but this one gets removed.

### 3.4 — P1 · Tests: what is unproven

`npm test` runs **100 tests, all passing**. Take no comfort from it: **zero of
them cover money movement.**

Fixed during handover: the runner previously used a narrow glob that silently
skipped `apps/web/lib/bonus/math.test.js` (9 real, passing tests). It now globs
`apps/web/lib/**/*.test.js`, so a new test file is picked up automatically.

What has **no test at all**:

- the entire withdrawal path — the money-out route
- `apps/web/lib/payments/settle.js`, the only module that calls `adjust_balance`
- `SupabaseWallet` — the wallet that actually holds real money (every engine
  test uses a fake)
- the 3× wagering / bonus rule (enforced in SQL that no test executes)
- double cashout, the async-race refund, and the whole round lifecycle
- the bankroll-derived risk limits
- the socket identity spoof that was previously exploited and fixed — no
  regression test guards it
- any end-to-end or integration test touching a database, real or fake

Two specific traps:

1. **The provably-fair test is a tautology.** Nothing independently recomputes
   the hash or the crash point — it calls the same function twice. Rewrite it to
   verify against an independent implementation or hard-coded known-good vectors.
2. **The player-facing verifier is a second, hand-copied implementation** of the
   engine with **zero parity test**. If the two drift, `/fairness` will call our
   own honest results fraudulent. Add a parity test over many rounds.

There is also **no CI** — nothing runs the suite before a deploy — and **no
ESLint config**, so `react-hooks/exhaustive-deps` has never run on this codebase.

### 3.5 — P1 · Configuration and repo hygiene

- **`apps/web/.env.local.example` is stale.** Missing `PAYMENTS_RAIL`,
  `INTOUCH_*`, `KYC_REQUIRED`, `HOUSE_FLOAT`, `MAX_BET_PCT`, `EXPOSURE_PCT`,
  `MINAT_LICENCE_REF`, `CORS_ORIGIN`, `PAYMENTS_ALLOW_MOCK`, `ALLOW_DIRECT_RAIL`
  and the VAPID keys; and `NEXT_PUBLIC_GAME_URL` should be empty. Regenerate it
  from `preflight.js` so the two cannot drift again.
- **The preflight never checks `NEXT_PUBLIC_SUPABASE_ANON_KEY`.** It can print
  "Supabase admin READY" on a deploy where **no player can log in**. Add the row.
- **A clean clone has no documentation.** `.gitignore` excludes `DEPLOY.md`,
  `SECURITY.md` and the business plans, so `git ls-files "*.md"` returned exactly
  one file before this document existed — while `render.yaml` refers to
  `DEPLOY.md`. Ask the owner for `DEPLOY.md` and `SECURITY.md` out of band.
- **Undeclared dependencies.** `rate-limiter-flexible` and `socket.io` are
  imported by a workspace that does not declare them; it works only through root
  hoisting. Declare them where they are used.
- **The support form posts to a hardcoded `http://localhost:3001`** and no such
  endpoint exists in the repo. The contact form is dead.
- `apps/web/package.json` has no `"type": "module"`, so Node reparses
  `preflight.js` on every boot and prints a `MODULE_TYPELESS_PACKAGE_JSON`
  warning. One line to fix.
- **Delete the local scratch files** if you receive the folder rather than a
  clone: `apps/web/seed.session.json` (holds a live Supabase access + refresh
  token), `apps/web/seed.tmp.mjs`, `apps/web/shot_auth.tmp.py`. They are
  git-ignored and were never committed — verified — but they seed and delete rows
  in the **live** project. Also `render.env` at the repo root holds live
  production secrets; never let it into a zip.
- `/play/t3dtest` is a test route that ships in the production build. Remove it.

### 3.6 — P1 · Mobile and accessibility

The market is ~90% budget Android at ~390 px on slow networks. This is the
product surface, so these are not cosmetic.

- **78 `:hover` declarations across 21 of 22 stylesheets, none guarded by
  `@media (hover: hover)`.** On Android a tapped control keeps its hover state
  until you tap elsewhere, so the UI looks stuck. One wrapper per file.
- **The shared `.pp-tab` primitive lacks `white-space: nowrap`**
  (`apps/web/app/globals.css:414`). French labels wrap — `TERMINÉS · 0` breaks on
  `/community`. Only `/play` patched it locally
  (`play.module.css:1082`); fix the primitive.
- **Touch targets under 44 px:** `/wallet` never got the touch pass (the "Tout
  retirer" control is a ~17 px text button), the responsible-gaming controls are
  28–32 px, and two overlay dismiss buttons are 34 px.
- **No dialog has a focus trap or focus restore** — see
  `apps/web/components/ui`. Every `aria-modal` is affected.
- **Auto-cashout is never sent to the server.** "Retrait auto ×" only fires if
  the browser is awake and receiving ticks, so a backgrounded phone or a dropped
  socket silently loses the player's stop-loss. It must be registered
  server-side with the bet.
- **First-run coach step 3** spotlights the action button while it is disabled.
- `/tournaments` desktop right half is dead space and states emptiness three
  times.

### 3.7 — P2 · Abuse and rate limiting

- Rate limits on deposit / withdraw / referral are keyed on a **client-spoofable
  `X-Forwarded-For`**. Key on the authenticated user id, and trust the proxy
  header only from the known proxy.
- **SMS OTP send has no application-level throttle** and bypasses the middleware
  entirely. This is a direct billing attack — someone can burn the SMS budget.
- `/api/push/subscribe` lets an authenticated user **take over another user's**
  push endpoint row. Scope the upsert to the caller.
- `GET /api/payments/callback` publishes provider configuration state including
  missing-config variable names outside production. Reduce it to a boolean.

---

## 4. Two things fixed during this handover

So the diff is not a surprise:

1. **Receipts can no longer certify a payment that did not happen.**
   `apps/web/lib/receipt.js` gained `settlementIsReal()` and `issueReceipt()` now
   refuses with `simulated_settlement` on a production deploy that is allowed to
   fake settlements. Both call sites (`settle.completeWithdrawal` and
   `/api/receipt/mint`) pass through that one choke point. `/api/receipt/mint`
   returns an honest 409 explaining the payout was simulated. Locked down by 8
   new tests in `apps/web/lib/receipt.test.js`.

   *Why it mattered:* the live demo settles withdrawals through the mock adapter
   while writing to the real wallet, so it was minting signed, publicly
   verifiable proof-of-payment for money that never moved. Those documents are
   the product's entire trust claim.

2. **The test runner no longer skips files** (see §3.4), and the limits in
   `render.env` were switched from hardcoded ceilings to bankroll-derived
   percentages — `MAX_BET` had been pinned at 100 000, which was 20× the intended
   stake and 2× the round exposure ceiling, so a single maximum bet could not
   even have been paid out.

---

## 5. The house economics, so the numbers make sense

Limits derive from one variable, `HOUSE_FLOAT`, in
`apps/game-server/src/config.js`:

```
maxBet        = HOUSE_FLOAT × MAX_BET_PCT   (0.05)
roundExposure = HOUSE_FLOAT × EXPOSURE_PCT  (0.5)
```

At `HOUSE_FLOAT=100000`: max bet 5 000, round exposure 50 000. Note that the
round ceiling is then only **10× a maximum stake**, and a round reaches 10×
roughly 9% of the time — so max-stake players **will** hit the cap until the
float grows toward **1 000 000 FCFA**. That is expected, documented, and not a
bug. Never hardcode `MAX_BET` or `MAX_ROUND_EXPOSURE`; a fixed ceiling is
reckless while the float is small and silently throttles winners after it grows.

`apps/web/lib/exposure.js` imports the engine config so there is exactly **one**
source of truth for these numbers. Keep it that way — there used to be a
duplicated default, and it drifted.

---

## 6. Suggested order of work

1. §3.1(b) — stop the three features that charge for nothing.
2. §3.1(a) — close the bonus withdrawal hole. **Write the test first.**
3. §3.3 — delete the crash-point override.
4. §3.2(a)(b) — make analytics fail closed; tighten the three RLS policies.
5. §3.1(c)(d)(e) — cashout credit, withdrawal refund, `is_blocked`.
6. §3.4 — build the money-path test harness, then the parity test for the
   verifier. Add CI so the suite runs before a deploy.
7. §3.6 — the mobile pass. Highest visible quality gain per hour of work.
8. §3.7 and §3.5 — abuse limits and config hygiene.

Before handing back: `npm test` green, `npm run build` clean, and the boot
preflight table read and understood. The money path should be walked end to end
at least once with real numbers, proving the balance moves **exactly once** per
step, that a double-submit is rejected, and that bonus balance cannot be
withdrawn. Nobody has done that yet.

---

## 7. One-off cleanup the owner must do

Not your call, but you should know it is outstanding, because it affects what you
see in the database:

- The Supabase `service_role` key needs rotating. It bypasses all RLS.
- `PAYMENTS_ALLOW_MOCK=1` is currently set on the live service, which is why
  simulated deposits credit real database balances. Any balance you see may have
  come from a simulated deposit — **those rows must be zeroed before real money
  is ever enabled**, or players will cash out real funds against deposits that
  never happened.
