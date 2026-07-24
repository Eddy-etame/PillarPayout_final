'use client';
// ============================================================================
// useDemoGame — client-side play-money (DÉMO) wallet for guests.
//
// It does NOT run its own timeline. It rides the REAL live rounds coming off the
// socket (phase / multiplier / crashPoint / roundId via useGame) so the demo has
// authentic timing, real crash points and the real provably-fair sequence — but
// bets are settled locally against a virtual balance that NEVER touches the
// server. placeBet/cashOut mirror the real useGame API so the page can route to
// either with a single `isGuest` branch. Returns { balance, myBet, lastResult,
// won, rounds, event, placeBet, cashOut, refill }.
//   • won   — cumulative demo PROFIT (the "locked winnings" teaser value)
//   • event — last settle {type:'win'|'loss', ...} used to trigger conversion CTAs
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { demoStart, DEMO_KEYS } from '@/lib/demo';

const readNum = (k, d) => {
  try {
    const v = parseFloat(localStorage.getItem(k));
    return Number.isFinite(v) ? v : d;
  } catch {
    return d;
  }
};
const writeNum = (k, v) => {
  try {
    localStorage.setItem(k, String(v));
  } catch {}
};

export function useDemoGame(g, loc) {
  const start = demoStart(loc);

  const [balance, setBalance] = useState(start);
  const [myBet, setMyBet] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [won, setWon] = useState(0);
  const [rounds, setRounds] = useState(0);
  const [event, setEvent] = useState(null);

  // Refs mirror state so the bet/cashout actions (fired from click handlers and
  // the auto-cashout effect) always read live values without stale closures.
  const balRef = useRef(start);
  const betRef = useRef(null);
  const wonRef = useRef(0);
  const roundsRef = useRef(0);
  const phaseRef = useRef(g.phase);
  const multRef = useRef(g.multiplier);
  const locRef = useRef(loc);
  const prevPhase = useRef(g.phase);
  const touchedRef = useRef(false); // once the player bets/refills we persist + stop following the locale seed

  // Keep live-round + locale refs current.
  useEffect(() => {
    phaseRef.current = g.phase;
    multRef.current = g.multiplier;
  }, [g.phase, g.multiplier]);
  useEffect(() => {
    locRef.current = loc;
  }, [loc]);

  // Hydrate a previously-persisted demo wallet exactly once.
  useEffect(() => {
    if (localStorage.getItem(DEMO_KEYS.balance) != null) {
      touchedRef.current = true;
      const b = readNum(DEMO_KEYS.balance, start);
      const w = readNum(DEMO_KEYS.won, 0);
      const r = readNum(DEMO_KEYS.rounds, 0);
      balRef.current = b;
      wonRef.current = w;
      roundsRef.current = r;
      setBalance(b);
      setWon(w);
      setRounds(r);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Until the first real interaction, the opening balance follows the resolved
  // locale (so a French guest opens on 10 €, a Cameroonian on 5 000 FCFA).
  useEffect(() => {
    if (touchedRef.current) return;
    balRef.current = start;
    setBalance(start);
  }, [start]);

  const persist = useCallback((b, w, r) => {
    touchedRef.current = true;
    writeNum(DEMO_KEYS.balance, b);
    writeNum(DEMO_KEYS.won, w);
    writeNum(DEMO_KEYS.rounds, r);
  }, []);

  // Settle against the live round: a crash loses an open bet; a fresh betting
  // window clears a spent (already-cashed) bet so the console resets cleanly.
  useEffect(() => {
    if (g.phase === 'crashed' && prevPhase.current !== 'crashed') {
      const b = betRef.current;
      if (b && !b.cashedOut) {
        betRef.current = null;
        setMyBet(null);
        setLastResult({ type: 'loss', amount: b.amount });
        setEvent({ type: 'loss', amount: b.amount, multiplier: g.crashPoint, id: Date.now() });
      }
    }
    if (g.phase === 'betting' && prevPhase.current !== 'betting') {
      if (betRef.current && betRef.current.cashedOut) {
        betRef.current = null;
        setMyBet(null);
      }
    }
    prevPhase.current = g.phase;
  }, [g.phase, g.crashPoint]);

  const placeBet = useCallback(
    (amount, autoCashout = null) => {
      if (phaseRef.current !== 'betting') return { ok: false, error: 'bet closed' };
      const amt = Number(amount) || 0;
      if (amt <= 0) return { ok: false, error: 'below minimum' };
      if (amt > balRef.current) return { ok: false, error: 'insufficient balance' };
      const nb = balRef.current - amt;
      balRef.current = nb;
      setBalance(nb);
      const bet = { amount: amt, cashedOut: false, autoCashout };
      betRef.current = bet;
      setMyBet(bet);
      const r = roundsRef.current + 1;
      roundsRef.current = r;
      setRounds(r);
      persist(nb, wonRef.current, r);
      return { ok: true, balance: nb };
    },
    [persist]
  );

  const cashOut = useCallback(() => {
    const b = betRef.current;
    if (!b || b.cashedOut) return { ok: false, error: 'no active bet' };
    if (phaseRef.current !== 'running') return { ok: false, error: 'too late' };
    const m = multRef.current;
    const payout = Math.floor(b.amount * m);
    const profit = Math.max(0, payout - b.amount);
    const nb = balRef.current + payout;
    balRef.current = nb;
    setBalance(nb);
    const settled = { ...b, cashedOut: true, multiplier: m };
    betRef.current = settled;
    setMyBet(settled);
    setLastResult({ type: 'win', amount: payout, multiplier: m });
    const w = wonRef.current + profit;
    wonRef.current = w;
    setWon(w);
    persist(nb, w, roundsRef.current);
    setEvent({ type: 'win', amount: payout, profit, multiplier: m, id: Date.now() });
    return { ok: true, balance: nb, payout, multiplier: m };
  }, [persist]);

  const refill = useCallback(() => {
    const nb = demoStart(locRef.current);
    balRef.current = nb;
    setBalance(nb);
    persist(nb, wonRef.current, roundsRef.current);
    return nb;
  }, [persist]);

  return { balance, myBet, lastResult, won, rounds, event, placeBet, cashOut, refill };
}

export default useDemoGame;
