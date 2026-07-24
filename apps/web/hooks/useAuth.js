'use client';
import { useEffect, useState } from 'react';
import { getSupabase } from '@/lib/supabase/client';

// Supabase session + profile layer. Method-agnostic: works with phone/OTP
// (recommended for the MoMo/Orange market) or email/password. No UI decisions baked in.
export function useAuth() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const sb = getSupabase();
    if (!sb) {
      setLoading(false);
      return;
    }
    sb.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data } = sb.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data?.subscription?.unsubscribe();
  }, []);

  useEffect(() => {
    const sb = getSupabase();
    if (!sb || !session?.user) {
      setProfile(null);
      return;
    }
    let alive = true;
    sb.from('profiles')
      .select('*')
      .eq('id', session.user.id)
      .single()
      .then(({ data }) => {
        if (alive) setProfile(data);
      });
    return () => {
      alive = false;
    };
  }, [session]);

  const signOut = async () => {
    const sb = getSupabase();
    await sb?.auth.signOut();
  };

  return { session, user: session?.user ?? null, profile, loading, signOut };
}
