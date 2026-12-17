'use client';
// Which sign-in methods actually work RIGHT NOW, read from Supabase's public
// auth settings (GET /auth/v1/settings — no secret, the anon key only).
//
// Why: phone/SMS sign-in is the market's natural door, but it only works once an
// SMS provider is enabled in Supabase. Until then every "Recevoir le code" ended
// in "Inscription bientôt disponible" — a door painted on a wall, while e-mail
// sign-in worked one tab away. The UI now follows the real configuration: phone
// is offered only when the provider is on, and comes back by itself the day it
// is switched on. Nothing to redeploy.
//
// Returns { phone, email } — each true / false, or null while unknown.
import { useEffect, useState } from 'react';

let cached = null; // one fetch per page load, shared by every caller

function loadMethods() {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    cached = Promise.resolve({ phone: false, email: false });
    return cached;
  }
  cached = fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`settings ${r.status}`))))
    .then((s) => ({
      phone: Boolean(s?.external?.phone),
      email: Boolean(s?.external?.email),
    }))
    .catch(() => {
      cached = null; // let a later mount retry
      return { phone: null, email: null };
    });
  return cached;
}

export function useAuthMethods() {
  const [methods, setMethods] = useState({ phone: null, email: null });
  useEffect(() => {
    let alive = true;
    loadMethods().then((m) => alive && setMethods(m));
    return () => {
      alive = false;
    };
  }, []);
  return methods;
}
