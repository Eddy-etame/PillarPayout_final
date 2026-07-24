import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

// ---------------------------------------------------------------------------
// Service-role admin client. Bypasses RLS — this is the ONLY place the
// game-server issues authoritative writes from: the adjust_balance() money RPC
// and the rounds/bets/round_results audit inserts. The service role key must
// NEVER reach the browser; it lives only in the server's env (Render).
//
// Returns null when the env isn't configured, so local dev can run the engine
// in demo mode without Supabase. The answer (client or null) is memoized.
// ---------------------------------------------------------------------------
let _admin;
let _resolved = false;
export function getSupabaseAdmin() {
  if (_resolved) return _admin;
  _resolved = true;
  const { supabaseUrl, serviceRoleKey } = config;
  if (!supabaseUrl || !serviceRoleKey) {
    _admin = null;
    return _admin;
  }
  _admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _admin;
}

// Verify a Supabase access token (JWT) presented on socket connect and return
// the authenticated auth user, or null if the token is missing/invalid/expired.
// getUser() validates the token against the Supabase auth server, so no local
// JWT secret is needed and revoked/expired tokens are rejected.
export async function verifyAccessToken(admin, token) {
  if (!admin || !token) return null;
  try {
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user) return null;
    return data.user;
  } catch {
    return null;
  }
}
