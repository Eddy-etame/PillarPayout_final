'use client';
import { createClient } from '@supabase/supabase-js';

// Browser client (anon key, RLS-enforced). Lazy so a missing env doesn't crash the app.
let _client;
export function getSupabase() {
  if (_client) return _client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    if (typeof window !== 'undefined') console.warn('[supabase] env not set — running without Supabase');
    return null;
  }
  _client = createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return _client;
}
