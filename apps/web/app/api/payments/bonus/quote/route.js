// POST /api/payments/bonus/quote — the HONEST deposit-match number.
//
// Given a deposit amount, returns the REAL bonus it would grant right now, drawn
// from the remaining daily budget via the HIDDEN taper (bonus_quote). The taper
// itself is never disclosed — only this final figure — but the deposit screen
// MUST show it before confirm: advertising "+100%" and paying less would be
// illegal false advertising, so the headline is only ever a ceiling and this is
// the number the player actually gets.
//
// Body:  { amount: <FCFA> }
// Reply: { amount, bonus, total, headlinePct }
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { quoteDepositMatch } from '@/lib/bonus';
import { LIMITS } from '@/lib/payments';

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
  if (!admin) return json({ error: 'Service indisponible.' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  // Auth so a quote is tied to a real session (and can't be scraped anonymously
  // to reverse-engineer the taper).
  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const amount = Math.round(Number(body?.amount));
  if (!Number.isFinite(amount) || amount < LIMITS.minDeposit) {
    return json({ error: `Le dépôt minimum est de ${LIMITS.minDeposit} FCFA.`, bonus: 0 }, 400);
  }
  if (amount > LIMITS.max) {
    return json({ error: `Le dépôt maximum est de ${LIMITS.max} FCFA.`, bonus: 0 }, 400);
  }

  const q = await quoteDepositMatch(admin, amount);
  if (!q.ok) return json({ error: 'Impossible de calculer le bonus.', bonus: 0 }, 500);

  // headlinePct is the advertised ceiling ("+100%"); `bonus` is the honest,
  // binding figure the player will actually receive on this deposit.
  return json({
    amount,
    bonus: q.bonus,
    total: amount + q.bonus,
    headlinePct: 100,
  });
}
