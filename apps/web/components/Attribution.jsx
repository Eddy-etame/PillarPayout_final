'use client';
// Attribution.jsx — the CLICK end of the CPA loop.
//
// A visitor lands on a paid link (…/?utm_source=facebook&utm_campaign=lancement,
// the short …/?src=whatsapp&camp=amis, or an ambassador's /r/<code>). This
// component parks that FIRST touch (localStorage + cookie), survives the signup
// detour, and once a session exists posts it ONCE to /api/attribution, which
// writes profiles.acq_* and user_attribution server-side.
//
// All the real work lives in lib/attribution.js; this is only the mount point.
// Deliberately dumb on purpose:
//   • it never sends identity or money — only labels; the server takes the
//     player from the access token;
//   • first touch is written once locally and once remotely, then a `sent` flag
//     stops it forever (the DB enforces the same rule anyway: user_id is the
//     primary key of user_attribution and duplicates are ignored);
//   • it renders nothing, never blocks paint, and swallows every error —
//     instrumentation must not be able to break the funnel.
import { useEffect, useRef } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { initAttribution, getAttribution, sendAttribution } from '@/lib/attribution';

const SENT = 'pp_acq_sent';

export default function Attribution() {
  const { session, loading } = useAuth();
  const posting = useRef(false);

  // 1) Capture the first touch as early as possible (before any auth exists),
  //    and fire the 'visit_attributed' analytics event for attributed visits.
  useEffect(() => {
    initAttribution();
  }, []);

  // 2) Once signed in, hand it to the server exactly once.
  useEffect(() => {
    if (loading || !session?.access_token || posting.current) return;
    try {
      if (localStorage.getItem(SENT)) return;
    } catch {
      /* private mode — on retentera, le serveur est idempotent */
    }
    const record = getAttribution();
    if (!record) return;
    const hasSignal =
      record.utm_source || record.utm_medium || record.utm_campaign || record.click_id || record.ref_code;
    if (!hasSignal) return;

    posting.current = true;
    sendAttribution()
      .then((res) => {
        if (res?.ok) {
          try {
            localStorage.setItem(SENT, '1');
          } catch {}
        }
      })
      .catch(() => {})
      .finally(() => {
        posting.current = false;
      });
  }, [loading, session]);

  return null;
}
