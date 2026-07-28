// Regression guard for the 0005 security lockdown migration.
//
// There is no live Postgres in CI, so this asserts the migration SQL still
// contains the exact grants/policies that close the audited anon-exploitable
// holes (.pp-research/harden-supabase-rls.md F1/F2/F3). If the consolidated
// migrations are ever regenerated and a revoke is dropped, this fails loudly
// instead of silently re-opening a money-minting hole.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const migrations = join(here, '..', '..', '..', 'supabase', 'migrations');
const sql0005 = readFileSync(join(migrations, '0005_harden_grants.sql'), 'utf8');
const sql0004 = readFileSync(join(migrations, '0004_bonus.sql'), 'utf8');

const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
const n0005 = norm(sql0005);

test('adjust_balance EXECUTE is revoked from every client role', () => {
  assert.match(
    n0005,
    /public\.adjust_balance\(uuid, numeric, text, text\)/,
    'adjust_balance signature must be listed for revoke'
  );
  assert.match(n0005, /revoke execute on function %s from public, anon, authenticated/);
  assert.match(n0005, /grant +execute on function %s to service_role/);
});

test('referral money RPCs are revoked from every client role', () => {
  for (const fn of [
    'public\\.qualify_referral\\(uuid, numeric, interval\\)',
    'public\\.pay_referral\\(bigint\\)',
    'public\\.pay_due_referrals\\(\\)',
  ]) {
    assert.match(n0005, new RegExp(fn), `${fn} must be in the revoke list`);
  }
});

test('profiles: client UPDATE is stripped to username only', () => {
  assert.match(n0005, /revoke update on profiles from anon, authenticated/);
  assert.match(n0005, /grant +update \(username\) on profiles to authenticated/);
});

test('profiles: BEFORE UPDATE trigger guards every protected column', () => {
  assert.match(n0005, /create trigger trg_profiles_guard/);
  assert.match(n0005, /before update on profiles/);
  // money + privilege columns: blocks self-minting and self-promotion to admin
  for (const col of [
    'balance',
    'real_balance',
    'bonus_balance',
    'role',
    'is_ambassador',
    'is_verified',
    'is_blocked',
    'referred_by',
    'referral_code',
  ]) {
    assert.match(
      n0005,
      new RegExp(`new\\.${col} is distinct from old\\.${col}`),
      `trigger must reject changes to ${col}`
    );
  }
  // the service_role / definer path stays allowed so the server keeps working
  assert.match(n0005, /_pp_is_privileged_writer\(\)/);
  assert.match(n0005, /'service_role'/);
});

test('RLS is enabled on every previously-uncovered table', () => {
  for (const tbl of [
    'insurance_claims',
    'tournament_prizes',
    'community_goal_contributions',
    'admin_logs',
    'game_metrics',
    'business_metrics',
  ]) {
    assert.match(
      n0005,
      new RegExp(`alter table ${tbl} enable row level security`),
      `RLS must be enabled on ${tbl}`
    );
  }
});

test('owner-only reads added; no client write policy on the locked tables', () => {
  assert.match(
    n0005,
    /policy "insurance_claims: read own" on insurance_claims for select using \(auth\.uid\(\) = user_id\)/
  );
  assert.match(
    n0005,
    /policy "tournament_prizes: read own" on tournament_prizes for select using \(auth\.uid\(\) = user_id\)/
  );
  // community counters stay public-read (write-locked); the house tables get no policy at all
  assert.match(
    n0005,
    /policy "goal_contribs: read all" on community_goal_contributions for select using \(true\)/
  );
  assert.doesNotMatch(
    n0005,
    /for (insert|update|delete)/,
    'no client write policy may be granted on the locked tables'
  );
});

test('0004 bonus/wallet revokes are still present (not regressed)', () => {
  const n0004 = norm(sql0004);
  for (const fn of ['grant_bonus', 'wallet_bet', 'wallet_payout', 'prepare_withdrawal']) {
    assert.match(
      n0004,
      new RegExp(`revoke execute on function ${fn}[^;]*from public, anon, authenticated`),
      `${fn} revoke must remain in 0004`
    );
  }
});
