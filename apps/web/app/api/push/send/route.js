// POST /api/push/send — fan a promo / bonus / "come play" nudge out over Web Push.
// Sends via the `web-push` library using the VAPID pair from env:
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY (+ optional VAPID_SUBJECT).
//
// Auth (either): an admin Supabase session (Bearer token, profiles.role='admin'),
// OR — when PUSH_SEND_SECRET is configured — a matching `x-push-secret` header so
// scheduled campaigns can trigger it server-to-server. No open access: a random
// logged-in player can never broadcast.
//
// Body: { userId?, userIds?, title, body?, url? }
//   - userIds / userId → target those players; omit both → broadcast to everyone
//     who has at least one subscription.
// Every targeted player also gets an in-app `notifications` row (inbox mirror).
// Endpoints that return 404/410 (gone) are pruned.
import webpush from 'web-push';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { safeString, sanitizeRedirectPath } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => Response.json(body, { status });

let vapidReady = false;
function initVapid() {
  if (vapidReady) return true;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return false;
  const subject = process.env.VAPID_SUBJECT || 'mailto:support@pillarpayout.com';
  webpush.setVapidDetails(subject, pub, priv);
  vapidReady = true;
  return true;
}

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

async function authorize(request, admin) {
  // Server-to-server: shared secret (only when configured).
  const secret = process.env.PUSH_SEND_SECRET;
  if (secret && request.headers.get('x-push-secret') === secret) return true;
  // Otherwise require an admin session.
  const user = await getUser(request, admin);
  if (!user) return false;
  const { data: profile } = await admin
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();
  return profile?.role === 'admin';
}

export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service de notifications indisponible.' }, 503);
  if (!initVapid()) return json({ error: 'Notifications push non configurées.' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  const allowed = await authorize(request, admin);
  if (!allowed) return json({ error: 'Accès refusé.' }, 403);

  const title = safeString(body?.title, 120);
  if (!title) return json({ error: 'Titre requis.' }, 400);
  const message = safeString(body?.body, 300);
  // Only a same-origin relative path is allowed as the click-through target —
  // never an off-site or javascript: URL smuggled into a notification.
  const url = sanitizeRedirectPath(body?.url, '/');

  // Resolve targets: explicit list, single id, or broadcast (null).
  let targetUserIds = null;
  if (Array.isArray(body?.userIds) && body.userIds.length) {
    targetUserIds = [...new Set(body.userIds.map(String))];
  } else if (body?.userId) {
    targetUserIds = [String(body.userId)];
  }

  // Load matching subscriptions.
  let query = admin.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth');
  if (targetUserIds) query = query.in('user_id', targetUserIds);
  const { data: subs, error: subErr } = await query;
  if (subErr) return json({ error: 'Échec du chargement des abonnements.' }, 500);

  // In-app inbox mirror for every targeted player (even those without a live push endpoint).
  const notifUserIds = targetUserIds || [...new Set((subs || []).map((s) => s.user_id))];
  if (notifUserIds.length) {
    await admin
      .from('notifications')
      .insert(notifUserIds.map((uid) => ({ user_id: uid, title, body: message, url })));
  }

  const payload = JSON.stringify({ title, body: message, url });
  let sent = 0;
  let failed = 0;
  const stale = [];

  await Promise.all(
    (subs || []).map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload
        );
        sent += 1;
      } catch (e) {
        failed += 1;
        if (e?.statusCode === 404 || e?.statusCode === 410) stale.push(s.endpoint);
      }
    })
  );

  // Drop dead endpoints so we stop wasting sends on them.
  if (stale.length) await admin.from('push_subscriptions').delete().in('endpoint', stale);

  return json({ ok: true, sent, failed, targeted: (subs || []).length });
}
