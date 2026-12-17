'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import { getSocket, getClientSeed } from '@/lib/socket';
import { reportSignal } from '@/lib/fingerprint';

// How long we call it "connexion…" before we call it what it is. A cold Render
// dyno answers in ~3-5s; past this the honest word is "hors ligne", not a dash.
const OFFLINE_AFTER_MS = 7000;

const initial = {
  connected: false,
  // THE TRUST DIAL. Three states, never a fourth:
  //   'connecting' → first paint / reconnecting. UI shows a skeleton, never a dash.
  //   'live'       → the socket is up. Every number on screen is real.
  //   'offline'    → the room did not answer. UI says so plainly, in words.
  // A bare "—" is a bug: it reads as "this product is broken" to a first-time
  // visitor who has no way to know a WebSocket exists.
  link: 'connecting',
  phase: 'idle', // idle | betting | running | crashed
  multiplier: 1,
  roundId: 0,
  serverSeedHash: null,
  crashPoint: null,
  bettingMs: 6000,
  roundStartedAt: 0,
  history: [],
  balance: 0,
  limits: { minBet: 100, maxBet: 100000 },
  houseEdge: 0.1,
  feed: [],
  chat: [],
  roundPlayers: [], // bets placed this round
  connectedPlayers: 0,
  myBet: null, // { amount, cashedOut, multiplier }
  lastResult: null, // { type:'win'|'loss', amount, multiplier }
  autoCash: null, // { multiplier, payout, capped, at } — last server-settled auto cash-out
};

export function useGame() {
  const [state, setState] = useState(initial);
  const socketRef = useRef(null);

  useEffect(() => {
    const s = getSocket();
    socketRef.current = s;
    const patch = (p) => setState((prev) => ({ ...prev, ...(typeof p === 'function' ? p(prev) : p) }));

    const onConnect = () => patch({ connected: true, link: 'live' });
    // A drop is never "connecting": we already know the room exists and stopped
    // answering. Say so, and let socket.io reconnect underneath.
    const onDisconnect = () => patch({ connected: false, link: 'offline' });
    const onConnectError = () => patch((prev) => (prev.connected ? {} : { link: 'offline' }));
    const onStats = (d) => patch({ connectedPlayers: d.players ?? 0 });
    const onHello = (d) =>
      patch((prev) => ({
        balance: d.balance ?? prev.balance,
        limits: d.limits || prev.limits,
        houseEdge: d.houseEdge ?? prev.houseEdge,
        connectedPlayers: d.players ?? prev.connectedPlayers,
        phase: d.snapshot?.phase || prev.phase,
        multiplier: d.snapshot?.multiplier || 1,
        roundId: d.snapshot?.roundId || 0,
        serverSeedHash: d.snapshot?.serverSeedHash || null,
        history: d.snapshot?.history || [],
      }));
    const onBetting = (d) =>
      patch({
        phase: 'betting',
        roundId: d.roundId,
        serverSeedHash: d.serverSeedHash,
        bettingMs: d.bettingMs || 6000,
        roundStartedAt: Date.now(),
        multiplier: 1,
        crashPoint: null,
        myBet: null,
        roundPlayers: [],
      });
    const onRunning = () => patch({ phase: 'running' });
    const onTick = (d) => patch({ multiplier: d.multiplier });
    const onCrashed = (d) =>
      patch((prev) => ({
        phase: 'crashed',
        crashPoint: d.crashPoint,
        multiplier: d.crashPoint,
        serverSeed: d.serverSeed,
        history: [{ roundId: d.roundId, crashPoint: d.crashPoint }, ...prev.history].slice(0, 40),
        lastResult: prev.myBet && !prev.myBet.cashedOut ? { type: 'loss', amount: prev.myBet.amount } : prev.lastResult,
        myBet: prev.myBet && !prev.myBet.cashedOut ? null : prev.myBet,
      }));
    // The room's record arrived after it opened (a cold database answered late):
    // the server sends the whole strip again, live rounds on top.
    const onHistory = (d) => {
      if (Array.isArray(d?.history)) patch({ history: d.history.slice(0, 40) });
    };
    const onFeedBet = (d) =>
      patch((prev) => ({
        feed: [{ kind: 'bet', ...d }, ...prev.feed].slice(0, 30),
        roundPlayers: prev.roundPlayers.some((p) => p.userId === d.userId)
          ? prev.roundPlayers
          : [{ userId: d.userId, username: d.username, amount: d.amount, cashed: null }, ...prev.roundPlayers].slice(0, 40),
      }));
    const onFeedCashout = (d) =>
      patch((prev) => ({
        feed: [{ kind: 'cashout', ...d }, ...prev.feed].slice(0, 30),
        roundPlayers: prev.roundPlayers.map((p) =>
          p.userId === d.userId ? { ...p, cashed: d.multiplier, payout: d.payout } : p
        ),
      }));
    const onChat = (d) => patch((prev) => ({ chat: [...prev.chat, d].slice(-60) }));
    // The SERVER settled this player's auto cash-out (it no longer depends on
    // this tab being awake). Mirror a manual cash-out exactly.
    const onAutoCash = (d) =>
      patch((prev) => ({
        balance: typeof d.balance === 'number' ? d.balance : prev.balance,
        myBet: prev.myBet ? { ...prev.myBet, cashedOut: true, multiplier: d.multiplier } : prev.myBet,
        lastResult: { type: 'win', amount: d.payout, multiplier: d.multiplier },
        autoCash: { multiplier: d.multiplier, payout: d.payout, capped: !!d.capped, at: Date.now() },
      }));

    // Belt and braces: some failure modes (a proxy that swallows the upgrade)
    // never fire connect_error, they just hang. Time-box the optimism.
    const offlineTimer = setTimeout(
      () => patch((prev) => (prev.connected ? {} : { link: 'offline' })),
      OFFLINE_AFTER_MS
    );

    s.on('connect', onConnect);
    s.on('connect_error', onConnectError);
    s.on('disconnect', onDisconnect);
    s.on('stats', onStats);
    s.on('hello', onHello);
    s.on('round:betting', onBetting);
    s.on('round:running', onRunning);
    s.on('tick', onTick);
    s.on('round:crashed', onCrashed);
    s.on('round:history', onHistory);
    s.on('feed:bet', onFeedBet);
    s.on('feed:cashout', onFeedCashout);
    s.on('chat', onChat);
    s.on('cashout:auto', onAutoCash);
    if (s.connected) onConnect();

    return () => {
      clearTimeout(offlineTimer);
      s.off('connect', onConnect);
      s.off('connect_error', onConnectError);
      s.off('disconnect', onDisconnect);
      s.off('stats', onStats);
      s.off('hello', onHello);
      s.off('round:betting', onBetting);
      s.off('round:running', onRunning);
      s.off('tick', onTick);
      s.off('round:crashed', onCrashed);
      s.off('round:history', onHistory);
      s.off('feed:bet', onFeedBet);
      s.off('feed:cashout', onFeedCashout);
      s.off('chat', onChat);
      s.off('cashout:auto', onAutoCash);
    };
  }, []);

  const sendChat = useCallback((text) => {
    const s = socketRef.current;
    if (s && String(text || '').trim()) s.emit('chat', { text });
  }, []);

  const placeBet = useCallback(
    (amount, autoCashout = null) =>
      new Promise((resolve) => {
        const s = socketRef.current;
        if (!s) return resolve({ ok: false, error: 'not connected' });
        // The auto target travels WITH the bet: the server settles it on its own
        // tick, so a sleeping phone or a dropped socket no longer loses it.
        s.emit('bet', { amount, clientSeed: getClientSeed(), autoCashout: autoCashout || undefined }, (res) => {
          if (res?.ok) {
            // Anti-abus : lie l'appareil au compte lors d'une vraie mise (1×/session).
            reportSignal('bet');
            setState((prev) => ({ ...prev, balance: res.balance, myBet: { amount, cashedOut: false, autoCashout } }));
          }
          resolve(res);
        });
      }),
    []
  );

  const cashOut = useCallback(
    () =>
      new Promise((resolve) => {
        const s = socketRef.current;
        if (!s) return resolve({ ok: false, error: 'not connected' });
        s.emit('cashout', {}, (res) => {
          if (res?.ok)
            setState((prev) => ({
              ...prev,
              balance: res.balance,
              myBet: prev.myBet ? { ...prev.myBet, cashedOut: true, multiplier: res.multiplier } : null,
              lastResult: { type: 'win', amount: res.payout, multiplier: res.multiplier },
            }));
          resolve(res);
        });
      }),
    []
  );

  return { ...state, placeBet, cashOut, sendChat };
}
