// POST /api/support — the contact form, landing in `support_messages`.
//
// Replaces a fetch to http://localhost:3001 that could never work in
// production. Validates everything server-side, throttles per hashed IP, and
// answers honestly: 201 stored · 400 invalid · 429 too many · 503 when the
// table is not there yet (migration 0013 not applied) or Supabase is absent.
// The UI never claims "envoyé" unless this returned 201.
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => NextResponse.json(body, { status });
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,120}\.[^\s@]{2,24}$/;

// 3 messages per 10 minutes per IP — a contact form, not a firehose.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 3;
const hits = new Map(); // ipHash -> number[] (timestamps)

function ipHash(request) {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
  const pepper = process.env.FRAUD_HASH_SECRET || 'pp-support';
  return crypto.createHmac('sha256', pepper).update(ip).digest('hex').slice(0, 32);
}

function throttled(key) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear(); // bounded memory under abuse
  return false;
}

export async function POST(request) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'invalid_body' }, 400);
  }
  const name = String(body?.name || '').trim();
  const email = String(body?.email || '').trim().toLowerCase();
  const message = String(body?.message || '').trim();
  // Honeypot: a field humans never see. Bots fill it; we pretend success.
  if (String(body?.website || '').trim()) return json({ ok: true }, 201);

  if (name.length < 1 || name.length > 80) return json({ ok: false, error: 'invalid_name' }, 400);
  if (!EMAIL_RE.test(email) || email.length > 160) return json({ ok: false, error: 'invalid_email' }, 400);
  if (message.length < 5 || message.length > 4000) return json({ ok: false, error: 'invalid_message' }, 400);

  const key = ipHash(request);
  if (throttled(key)) return json({ ok: false, error: 'rate_limited' }, 429);

  const admin = getSupabaseAdmin();
  if (!admin) return json({ ok: false, error: 'support_unavailable' }, 503);

  const { error } = await admin.from('support_messages').insert({ name, email, message, ip_hash: key });
  if (error) {
    // 42P01 / PGRST205: the table is not there yet (migration 0013 pending).
    console.error(`[support] insert failed: ${error.code || ''} ${error.message}`);
    return json({ ok: false, error: 'support_unavailable' }, 503);
  }
  return json({ ok: true }, 201);
}
