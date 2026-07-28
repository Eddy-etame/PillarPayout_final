'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import { getSocket, getClientSeed } from '@/lib/socket';
import { reportSignal } from '@/lib/fingerprint';

const initial = {
  connected: false,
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
};

export function useGame() {
  const [state, setState] = useState(initial);
  const socketRef = useRef(null);

  useEffect(() => {
    const s = getSocket();
    socketRef.current = s;
    const patch = (p) => setState((prev) => ({ ...prev, ...(typeof p === 'function' ? p(prev) : p) }));

    const onConnect = () => patch({ connected: true });
    const onDisconnect = () => patch({ connected: false });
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

    s.on('connect', onConnect);
    s.on('disconnect', onDisconnect);
    s.on('stats', onStats);
    s.on('hello', onHello);
    s.on('round:betting', onBetting);
    s.on('round:running', onRunning);
    s.on('tick', onTick);
    s.on('round:crashed', onCrashed);
    s.on('feed:bet', onFeedBet);
    s.on('feed:cashout', onFeedCashout);
    s.on('chat', onChat);
    if (s.connected) onConnect();

    return () => {
      s.off('connect', onConnect);
      s.off('disconnect', onDisconnect);
      s.off('stats', onStats);
      s.off('hello', onHello);
      s.off('round:betting', onBetting);
      s.off('round:running', onRunning);
      s.off('tick', onTick);
      s.off('round:crashed', onCrashed);
      s.off('feed:bet', onFeedBet);
      s.off('feed:cashout', onFeedCashout);
      s.off('chat', onChat);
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
        s.emit('bet', { amount, clientSeed: getClientSeed() }, (res) => {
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
