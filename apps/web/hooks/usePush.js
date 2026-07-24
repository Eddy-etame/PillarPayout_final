'use client';
import { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '@/lib/supabase/client';

// Web Push opt-in. subscribe() asks permission, registers the service worker,
// creates a PushSubscription with our VAPID public key, then POSTs it to
// /api/push/subscribe. status walks: idle → prompt → granted → subscribed
// (or unsupported | denied | error). Safe on the server (guards on `window`).
const VAPID_PUBLIC = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function isSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function usePush() {
  const [status, setStatus] = useState('idle'); // idle|unsupported|prompt|granted|denied|subscribed|error
  const [permission, setPermission] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isSupported()) {
      setStatus('unsupported');
      return;
    }
    const perm = Notification.permission;
    setPermission(perm);
    setStatus(perm === 'granted' ? 'granted' : perm === 'denied' ? 'denied' : 'prompt');
  }, []);

  const subscribe = useCallback(async () => {
    setError(null);
    if (!isSupported()) {
      setStatus('unsupported');
      return { ok: false, error: 'unsupported' };
    }
    if (!VAPID_PUBLIC) {
      setStatus('error');
      setError('vapid_missing');
      return { ok: false, error: 'vapid_missing' };
    }

    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setStatus(perm === 'denied' ? 'denied' : 'prompt');
        return { ok: false, error: 'permission' };
      }

      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC),
        });
      }

      const sb = getSupabase();
      const sessionRes = sb ? await sb.auth.getSession() : null;
      const token = sessionRes?.data?.session?.access_token;
      if (!token) {
        setStatus('error');
        setError('auth');
        return { ok: false, error: 'auth' };
      }

      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
      if (!res.ok) {
        setStatus('error');
        setError('store');
        return { ok: false, error: 'store' };
      }

      setStatus('subscribed');
      return { ok: true };
    } catch (e) {
      setStatus('error');
      setError(e?.message || 'error');
      return { ok: false, error: e?.message || 'error' };
    } finally {
      setBusy(false);
    }
  }, []);

  return { status, permission, busy, error, supported: isSupported(), subscribe };
}
