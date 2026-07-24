// POST /api/push/subscribe — store (or refresh) a browser Web Push subscription.
// Auth: Bearer <supabase access token>. Body: { subscription } where subscription
// is the object returned by PushSubscription.toJSON() ({ endpoint, keys:{p256dh,auth} }).
// Upsert on endpoint (service role, bypasses RLS) so re-subscribing is idempotent.
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => Response.json(body, { status });

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service de notifications indisponible.' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const sub = body?.subscription || body;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    return json({ error: 'Abonnement push invalide.' }, 400);
  }

  const { error } = await admin.from('push_subscriptions').upsert(
    {
      user_id: user.id,
      endpoint,
      p256dh,
      auth,
      user_agent: request.headers.get('user-agent') || null,
    },
    { onConflict: 'endpoint' }
  );

  if (error) return json({ error: "Échec de l'enregistrement de l'abonnement." }, 500);

  return json({ ok: true });
}
