// ============================================================================
// lib/receipt.js — LE REÇU DE RETRAIT (SERVER-ONLY).
//
// The single hardest thing to prove to a Cameroonian player is not that the
// game is fair — /fairness already does that with mathematics. It is that WE
// PAY. Every dead betting site in this market looked honest right up to the
// day the withdrawals stopped, so a promise on our own homepage is worth
// nothing. The only credible witness is a player who has already been paid,
// talking in a WhatsApp group we do not control.
//
// This module mints what that player carries: a document with an opaque
// reference, the date, the DURATION of the payout, and a key that anyone —
// with no account, on any phone — can check against our public verifier.
//
// ----------------------------------------------------------------------------
// WHAT A RECEIPT CONTAINS, AND WHAT IT MUST NEVER CONTAIN
// ----------------------------------------------------------------------------
// Contains: reference, date, duration, verification key, the wordmark.
// Never contains: an amount, a balance, a total, a name, a phone number.
//
// Two reasons, and they point the same way. For the PLAYER: "PillarPayout paid
// me in 6 minutes" is proof; "PillarPayout paid me 45 000 FCFA" is a target
// painted on his back in a group chat of 200 people. For the HOUSE: we are
// pre-licence, and a dated public artefact stating sums is documentary evidence
// and a volunteered taxable base. Times and counts answer the only question
// that matters — do they pay, and how fast — without answering how much we hold.
//
// See supabase/migrations/0010_withdrawal_receipts.sql: the receipts table has
// no amount column at all, so this is structurally enforced, not merely
// remembered.
//
// ----------------------------------------------------------------------------
// WHY TWO SECRETS-DERIVED STRINGS (a ref AND a key)
// ----------------------------------------------------------------------------
//   ref = PP-XXXXXXXX  — HMAC of the transaction id. IDENTIFIES the receipt.
//                        Opaque on purpose: a sequential id printed on a shared
//                        document publishes our transaction volume, and volume
//                        is one subtraction from an amount estimate.
//   key = 12 hex chars — HMAC of the ref. AUTHENTICATES it.
//
// The verifier checks the key BEFORE it touches the database, so the public
// endpoint cannot be walked to enumerate receipts, and a leaked list of refs
// alone verifies nothing. Both are printed on the document precisely so a
// recipient can retype them from a screenshot — a screenshot has no clickable
// links, so a receipt whose only verification path is a tappable URL is a
// receipt nobody will ever check.
//
// ----------------------------------------------------------------------------
// A RECEIPT FOR A PAYMENT THAT NEVER HAPPENED IS A FORGERY WE SIGNED OURSELVES
// ----------------------------------------------------------------------------
// The note above says a forgeable receipt is worse than no receipt. The same
// logic, one step further: a PERFECTLY SIGNED receipt for a simulated payout is
// worse still, because nothing about it looks wrong. It verifies. It is exactly
// the artefact a player is meant to trust, attesting to a transfer where no
// franc left the building — and this product's whole trust claim rests on those
// documents being true.
//
// This is not hypothetical. A production deploy carrying PAYMENTS_ALLOW_MOCK=1
// settles withdrawals through the MOCK adapter while writing to the REAL wallet,
// so every demo payout was minting a verifiable proof of payment. Hence the
// guard in issueReceipt(): in production, if this deployment is allowed to mint
// fake settlements, it may not mint receipts. Refuse, loudly, at the one choke
// point BOTH call sites (settle.completeWithdrawal and /api/receipt/mint) pass
// through, so no future caller can route around it.
//
// Development is deliberately exempt: `npm run dev` must still be able to walk
// the receipt flow end to end.
//
// NEVER import this from client code (node:crypto + the signing secret).
// ============================================================================
import crypto from 'node:crypto';
import { isMockAllowed } from './payments/providers.js';

// ---------------------------------------------------------------------------
// SECRET. Reuses FRAUD_HASH_SECRET if no dedicated one is set — same class of
// secret (server pepper), one less thing to forget on a Render dashboard.
// In production with neither, receipts are DISABLED rather than signed with a
// guessable key: a forgeable receipt is worse than no receipt, because the
// whole point of the artefact is that it cannot be faked.
// ---------------------------------------------------------------------------
const SECRET = process.env.RECEIPT_HASH_SECRET || process.env.FRAUD_HASH_SECRET || '';
const DEV_SECRET = 'pillarpayout-dev-receipt-secret';
const IS_PROD = process.env.NODE_ENV === 'production';

let _warned = false;
function signingKey() {
  if (SECRET) return SECRET;
  if (IS_PROD) return null;
  if (!_warned) {
    _warned = true;
    // eslint-disable-next-line no-console
    console.warn('[receipt] RECEIPT_HASH_SECRET unset — using the dev key. Receipts are DISABLED in production without it.');
  }
  return DEV_SECRET;
}

/** Can receipts be issued/verified at all in this environment? */
export function receiptsEnabled() {
  return signingKey() != null;
}

/**
 * True when this deployment settles payments for real, so a receipt it mints is
 * a truthful record. False on a production deploy that is allowed to fake
 * settlements (PAYMENTS_ALLOW_MOCK=1) — see the header note.
 *
 * Reads NODE_ENV at CALL time rather than reusing the module-level IS_PROD. Two
 * reasons: server.mjs runs this after Next has loaded its env files, and a
 * load-time constant here would make the guard untestable in-process (its two
 * halves would disagree — one frozen at import, one live).
 */
export function settlementIsReal() {
  if (process.env.NODE_ENV !== 'production') return true;
  return !isMockAllowed();
}

const hmac = (domain, msg) =>
  crypto.createHmac('sha256', signingKey() || '').update(`${domain}|${msg}`).digest();

// Crockford-ish base32 — no I, L, O or U. A receipt is read off a screenshot
// and typed by hand on a cracked 5" screen; "was that a 0 or an O" is a failed
// verification, and a failed verification reads as a lie.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const REF_LEN = 8; // 40 bits of opaque space — unguessable, still typeable.

function base32(buf, len) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += ALPHABET[buf[i] % ALPHABET.length];
  return out;
}

/**
 * The opaque public reference for a withdrawal.
 * `attempt` > 0 re-derives on the (astronomically unlikely) primary-key
 * collision — the caller retries rather than failing to issue a receipt.
 */
export function makeRef(txId, attempt = 0) {
  return `PP-${base32(hmac('ref', `${txId}:${attempt}`), REF_LEN)}`;
}

/** The verification key printed on the document and carried in ?h=. */
export function receiptKey(ref) {
  return hmac('key', normalizeRef(ref)).toString('hex').slice(0, 12);
}

/**
 * Accept what a human actually types: lower case, missing prefix, spaces,
 * stray dashes. Returns '' when the shape can never be one of ours.
 */
export function normalizeRef(input) {
  const raw = String(input || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = raw.startsWith('PP') ? raw.slice(2) : raw;
  if (!new RegExp(`^[${ALPHABET}]{${REF_LEN}}$`).test(body)) return '';
  return `PP-${body}`;
}

/** Constant-time key check. Never throws, never leaks which half was wrong. */
export function keyMatches(ref, given) {
  const clean = String(given || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  const expected = receiptKey(ref);
  if (clean.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(expected));
  } catch {
    return false;
  }
}

/**
 * Issue (or return the already-issued) receipt for a COMPLETED withdrawal.
 *
 * Idempotent: a withdrawal has exactly one receipt for its whole life, so the
 * reference a player shared on Monday still verifies on Friday. `tx_id` is
 * UNIQUE in the table, which is what makes the race safe — two concurrent
 * callers, one row.
 *
 * The timestamps are FROZEN into the receipt row rather than read live from
 * payment_transactions, because that table's `updated_at` moves on every later
 * write (trg_pay_updated). A receipt that silently re-times itself months after
 * it was shared is not a receipt.
 *
 * @param {object} admin  service-role Supabase client
 * @param {object} tx     { id, user_id, created_at, updated_at } — NO amount is
 *                        read, passed, or stored anywhere on this path.
 * @returns {Promise<{ok:boolean, ref?:string, key?:string, requestedAt?:string,
 *                    completedAt?:string, code?:string}>}
 */
export async function issueReceipt(admin, tx) {
  if (!receiptsEnabled()) return { ok: false, code: 'receipts_disabled' };
  // A receipt asserts "we paid this". On a deploy that fakes settlements it
  // would assert a payment that never happened — so refuse before signing
  // anything. See the header note; this is the single choke point.
  if (!settlementIsReal()) return { ok: false, code: 'simulated_settlement' };
  if (!admin || !tx?.id || !tx?.user_id) return { ok: false, code: 'bad_input' };

  const existing = await admin
    .from('withdrawal_receipts')
    .select('ref, requested_at, completed_at')
    .eq('tx_id', tx.id)
    .maybeSingle();

  if (existing?.data?.ref) {
    const ref = existing.data.ref;
    return {
      ok: true,
      ref,
      key: receiptKey(ref),
      requestedAt: existing.data.requested_at,
      completedAt: existing.data.completed_at,
    };
  }

  const requestedAt = tx.created_at || tx.updated_at || new Date().toISOString();
  const completedAt = tx.updated_at || requestedAt;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const ref = makeRef(tx.id, attempt);
    const { data, error } = await admin
      .from('withdrawal_receipts')
      .insert({
        ref,
        tx_id: tx.id,
        user_id: tx.user_id,
        requested_at: requestedAt,
        completed_at: completedAt,
      })
      .select('ref, requested_at, completed_at')
      .maybeSingle();

    if (data?.ref) {
      return { ok: true, ref: data.ref, key: receiptKey(data.ref), requestedAt, completedAt };
    }

    // 23505 = unique violation. Either this tx was issued a receipt by a
    // concurrent caller (→ read it back), or the ref collided (→ re-derive).
    if (error?.code === '23505') {
      const again = await admin
        .from('withdrawal_receipts')
        .select('ref, requested_at, completed_at')
        .eq('tx_id', tx.id)
        .maybeSingle();
      if (again?.data?.ref) {
        return {
          ok: true,
          ref: again.data.ref,
          key: receiptKey(again.data.ref),
          requestedAt: again.data.requested_at,
          completedAt: again.data.completed_at,
        };
      }
      continue; // ref collision — next attempt derives a different one
    }

    return { ok: false, code: 'insert_failed' };
  }

  return { ok: false, code: 'ref_collision' };
}

/** Duration in ms between the two frozen timestamps, floored at 0. */
export function durationMs(requestedAt, completedAt) {
  const a = Date.parse(requestedAt);
  const b = Date.parse(completedAt);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, b - a);
}

export default { receiptsEnabled, settlementIsReal, makeRef, receiptKey, normalizeRef, keyMatches, issueReceipt, durationMs };
