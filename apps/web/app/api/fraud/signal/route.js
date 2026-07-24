// POST /api/fraud/signal — ingest a device/IP fingerprint for the signed-in user.
//
// The client (lib/fingerprint.js → reportSignal) posts its stable device hash on
// signup, login and bet. We attach the request IP (server-observed, un-spoofable
// by the body) and store a peppered, one-way row in `device_signals`. That
// history is what /api/referral cross-checks to catch same-device / same-IP
// multi-accounting. No money, no PII stored — equality tokens only.
//
// Body:  { event, fingerprint }   Auth: Bearer <supabase access token>
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { captureSignals, recordSignal } from '@/lib/fraud';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => NextResponse.json(body, { status });

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

export async function POST(request) {
  const admin = getSupabaseAdmin();
  // Degrade quietly: telemetry must never surface an error to the client.
  if (!admin) return json({ ok: false, skipped: true });

  const user = await getUser(request, admin);
  if (!user) return json({ ok: false, skipped: true }); // unauth → nothing to attribute

  let body = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const signals = captureSignals(request, body);
  await recordSignal(admin, { userId: user.id, event: body?.event, signals });

  return json({ ok: true });
}
