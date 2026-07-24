'use client';
import { io } from 'socket.io-client';

let socket;

export function getSocket() {
  if (socket) return socket;
  // Empty NEXT_PUBLIC_GAME_URL => connect to the page's own origin (the merged
  // Next + Socket.IO server on one host). Set it only to target a separate host.
  const url = process.env.NEXT_PUBLIC_GAME_URL || undefined;

  let userId = null;
  let username = null;
  if (typeof window !== 'undefined') {
    userId = localStorage.getItem('pp_uid');
    if (!userId) {
      userId = 'p_' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem('pp_uid', userId);
    }
    username = localStorage.getItem('pp_name') || 'Player' + userId.slice(2, 6).toUpperCase();
  }

  const opts = { transports: ['websocket', 'polling'], path: '/socket.io', auth: { userId, username } };
  socket = url ? io(url, opts) : io(opts);
  return socket;
}
