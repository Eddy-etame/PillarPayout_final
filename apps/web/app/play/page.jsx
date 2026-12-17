'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useGame } from '@/hooks/useGame';
import PillarMark from '@/components/PillarMark';

// The crown jewel — real WebGL 3D. r3f cannot SSR, so load it client-only.
const Tower3D = dynamic(() => import('@/components/Tower3D'), {
  ssr: false,
  loading: () => <div className="tower-canvas" style={{ background: '#06070c' }} />,
});
import { Badge, Button, Modal, StatTile, Tabs, useToast } from '@/components/ui';
import { formatMultiplier, formatNumber, multiplierTier } from '@/lib/format';
import { play, toggleMute, isMuted, onMuteChange, primeAudio } from '@/lib/sound';
import { useLocale } from '@/hooks/useLocale';
import { useAuth } from '@/hooks/useAuth';
import { useDemoGame } from '@/hooks/useDemoGame';
import { formatMoney, formatAmount, betPresets, resolveDefaultBet, FALLBACK } from '@/lib/locale';
import { demoCopy, DEMO_KEYS } from '@/lib/demo';
import { track } from '@/lib/analytics';
import { buildInviteShare, canNativeShare, shareOrCopy } from '@/lib/share';
import ConvertCta from '@/components/play/ConvertCta';
import CashoutFlash from '@/components/play/CashoutFlash';
import AgeGate from '@/components/AgeGate';
import FirstRunCoach from '@/components/play/FirstRunCoach';
import HowToPlay from '@/components/play/HowToPlay';
import styles from './play.module.css';

// SSR-stable initial stake: Cameroon / FCFA default, variant A (deterministic —
// no navigator, no localStorage). Refined to the real locale + A/B default on mount.
const SEED_BET = resolveDefaultBet(FALLBACK, 'A');
const AUTO_PRESETS = [1.5, 2, 5];
const TABS = [
  { value: 'players', label: 'Joueurs' },
  { value: 'live', label: 'Direct' },
  { value: 'history', label: 'Historique' },
  { value: 'chat', label: 'Chat' },
];

// In-game nav — /play is a full-bleed route with no global Header, so it must
// carry its own way back out. Same destinations & labels as the site Header.
const NAV = [
  { href: '/', label: 'Accueil' },
  { href: '/play', label: 'Jouer' },
  { href: '/tournaments', label: 'Tournois' },
  { href: '/community', label: 'Communauté' },
  { href: '/wallet', label: 'Portefeuille' },
];

const PHASE = {
  betting: { label: 'MISES OUVERTES', tone: 'gold' },
  running: { label: 'ÇA MONTE', tone: 'mint' },
  crashed: { label: 'EFFONDRÉ', tone: 'crash' },
  idle: { label: 'CONNEXION', tone: 'default' },
};

// Backend errors arrive in English — surface them in French.
const ERR_FR = {
  'not connected': 'Non connecté',
  'insufficient balance': 'Solde insuffisant',
  'insufficient funds': 'Solde insuffisant',
  'bet closed': 'Mises fermées',
  'betting closed': 'Mises fermées',
  'round in progress': 'Tour déjà lancé',
  'no active bet': 'Aucune mise active',
  'already cashed out': 'Déjà encaissé',
  'too late': 'Trop tard',
  'below minimum': 'En dessous du minimum',
  'above maximum': 'Au-dessus du maximum',
  // The room seated this socket as a spectator (no or expired session).
  auth_required: 'Session expirée — reconnectez-vous pour miser.',
  rate_limited: 'Trop rapide — réessayez dans une seconde.',
  invalid_amount: 'Montant invalide',
  wallet_unavailable: 'Solde momentanément indisponible — réessayez.',
};
const errFr = (e) => ERR_FR[String(e || '').toLowerCase()] || String(e || 'Erreur');

const tierClass = (m) => {
  const t = multiplierTier(m);
  return t === 'low' ? styles.hlow : t === 'mid' ? styles.hmid : styles.hhigh;
};

/**
 * The pre-round countdown, isolated so its 10Hz timer re-renders these few nodes
 * instead of the whole route.
 *
 * This is the shape to copy for anything else that ticks on this page: own the
 * interval in the smallest component that displays the value. Hoisting the timer
 * into <Play> meant every tick reconciled the bet controls, the player list, the
 * chat log and the history strip — 890 lines of tree — to move one number.
 */
function BettingCountdown({ roundStartedAt, bettingMs, players }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);

  const secs = roundStartedAt ? Math.max(0, (roundStartedAt + bettingMs - now) / 1000) : 0;
  const pct = Math.min(100, bettingMs ? (secs / (bettingMs / 1000)) * 100 : 0);

  return (
    <div className={styles.countdown}>
      <div className={styles.cbarTrack}>
        <div className={styles.cbarFill} style={{ width: `${pct}%` }} />
      </div>
      <span>
        PROCHAIN TOUR DANS <b>{secs.toFixed(1)}s</b> · {players} joueur{players > 1 ? 's' : ''}
      </span>
    </div>
  );
}

export default function Play() {
  const g = useGame();
  const toast = useToast();
  const loc = useLocale();
  const pathname = usePathname();
  // `profile` carries the referral_code — the whole share loop hangs off it, so
  // it is read here and not re-fetched anywhere else on this route.
  const { user, profile, loading: authLoading } = useAuth();

  // Guest = no Supabase session (also the case when Supabase isn't configured).
  // Guests play with client-side virtual credits (DÉMO) against the real live
  // rounds; only authenticated players place real bets / cash out real money.
  const isGuest = !authLoading && !user;
  const demo = useDemoGame(g, loc);
  const dc = demoCopy(loc);

  // Active money source — the real engine for members, the demo wallet for guests.
  const balance = isGuest ? demo.balance : g.balance;
  const myBet = isGuest ? demo.myBet : g.myBet;
  const lastResult = isGuest ? demo.lastResult : g.lastResult;

  const [amount, setAmount] = useState(SEED_BET);
  const [auto, setAuto] = useState('');
  const [tab, setTab] = useState('players');
  const [narrow, setNarrow] = useState(false); // viewport ≤1080 → collapse the rail into tabs
  const [menuOpen, setMenuOpen] = useState(false); // in-game nav dropdown
  const [chatText, setChatText] = useState('');
  const [busy, setBusy] = useState(false);
  const [fairOpen, setFairOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false); // permanent "Comment jouer" modal
  // The 18+ gate owns the screen first. The first-run coach only speaks once
  // the gate is satisfied (members never see a gate, so it is free for them).
  const [ageCleared, setAgeCleared] = useState(false);
  const [uid, setUid] = useState(null);
  const [muted, setMutedState] = useState(false);
  // one-shot payload for the shareable win frame (null = dormant, costs nothing)
  const [winFlash, setWinFlash] = useState(null);
  // Conversion CTA: { variant, amount } | null. Fired at demo emotional peaks.
  const [cta, setCta] = useState(null);
  const ctaGate = useRef({ lastEventId: 0, lastShownRound: -99, dismissals: 0, seen: {} });
  // The win frame and the conversion sheet both fire off a cash-out. These two
  // refs order them: while a frame is on screen the sheet waits here and opens
  // when the frame finishes. Refs, not state — showCta is a useCallback and
  // reading state there would need it in the deps, re-creating it every round.
  const winFlashRef = useRef(false);
  const pendingCta = useRef(null);
  const autoFired = useRef(false);
  const chatlogRef = useRef(null);
  const menuRef = useRef(null);
  const lastClimb = useRef(0);
  const prevPhase = useRef('idle');
  const editedRef = useRef(false); // user has touched the stake → stop auto-syncing the locale default
  const abSent = useRef('');

  // Locale-driven money formatter + quick-pick ladder (purchasing-power scaled).
  const money = useCallback((n) => formatMoney(n, loc), [loc]);
  // Quick-picks, never offering a stake the server would refuse.
  //
  // The ladder is a market constant (100 / 500 / 1 000 / 2 500 …) while the real
  // ceiling now rides the bankroll (MAX_BET = 1% of HOUSE_FLOAT). Left unfiltered
  // the panel happily showed a 10 000 chip that came back "Bet must be between
  // 100 and 1 000" — the worst possible first impression, because the product
  // itself invited the tap. Offer only what can actually be staked; if the
  // ceiling lands between rungs, keep the ceiling itself as the top chip so the
  // maximum is always one tap away.
  //
  // The server's ceiling is denominated in the ROOM's currency (FCFA). It only
  // applies to a visitor whose display currency IS that currency: applied to a
  // € visitor it turned "100 000 FCFA" into a "100 000 €" chip next to a 10 €
  // demo balance. Any other currency keeps its own market ceiling.
  const quicks = useMemo(() => {
    const serverCeilingApplies = loc.currency === 'XAF' || loc.currency === 'XOF';
    const serverCeiling = serverCeilingApplies ? g.limits?.maxBet : null;
    const ceiling = serverCeiling ?? loc.maxBet ?? Infinity;
    const within = betPresets(loc).filter((v) => v <= ceiling);
    // The "max is one tap away" chip is the server's REAL cap only — a market
    // ceiling (1 000 €, 500 000 ₦) is a guard, not a stake anyone should be
    // offered next to a 10 € demo balance.
    if (Number.isFinite(serverCeiling) && !within.includes(serverCeiling)) within.push(serverCeiling);
    return within.sort((a, b) => a - b);
  }, [loc, g.limits?.maxBet]);
  const setAmt = useCallback((v) => {
    editedRef.current = true;
    setAmount(v);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') setUid(localStorage.getItem('pp_uid'));
  }, []);

  // ---- First-run coach gating -------------------------------------------
  // Guests must clear the 18+ gate first; members arrive already verified.
  // Either way we wait for auth to resolve so the coach never starts, then
  // finds itself behind a gate that appears a tick later.
  const onAgeCleared = useCallback(() => setAgeCleared(true), []);
  const coachReady = !authLoading && (!isGuest || ageCleared);

  // ---- In-game nav dropdown: active route + close on Escape / outside click --
  const isActive = useCallback(
    (href) => (href === '/' ? pathname === '/' : pathname === href || pathname?.startsWith(href + '/')),
    [pathname]
  );
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Desktop shows the whole social dashboard at once (players + feed + chat).
  // Only when the viewport can't hold three columns do we fall back to tabs.
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1080px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  // ---- Sound: mute toggle (persisted in sound.js → localStorage) ----
  useEffect(() => {
    setMutedState(isMuted());
    return onMuteChange(setMutedState);
  }, []);
  const onToggleMute = useCallback(() => {
    primeAudio(); // unlock the AudioContext inside a real user gesture
    toggleMute();
  }, []);

  // ---- Invite: the standing share entry point ------------------------------
  // /profile already holds the referral panel, but nobody leaves a live table to
  // go find it. This is the same link, one tap from the board — and it is a
  // BUTTON the player has to press, never a prompt that appears on its own. A
  // guest has no code, so their link is the bare domain (lib/share decides).
  const onInvite = useCallback(async () => {
    setMenuOpen(false);
    const payload = buildInviteShare({ code: profile?.referral_code });
    track('share_invite_click', {
      where: 'play_topbar',
      has_code: Boolean(profile?.referral_code),
      native: canNativeShare(),
    });
    const result = await shareOrCopy(payload, { where: 'play_topbar' });
    if (result === 'copied') toast.success('Message et lien copiés — collez-les sur WhatsApp.');
    else if (result === 'failed') toast.error('Partage impossible sur cet appareil.');
  }, [profile?.referral_code, toast]);

  // ---- Sound: rising-tension climb tick — pitch tracks the multiplier ----
  useEffect(() => {
    if (g.phase !== 'running') return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastClimb.current < 85) return; // throttle to keep cues from stacking
    lastClimb.current = now;
    play('climb', { value: g.multiplier });
  }, [g.multiplier, g.phase]);

  // ---- Sound: crash boom on the round collapsing ----
  useEffect(() => {
    if (g.phase === 'crashed' && prevPhase.current !== 'crashed') play('crash');
    prevPhase.current = g.phase;
  }, [g.phase]);

  // The 10Hz betting countdown used to live here as
  // `setInterval(() => setTick(t => t + 1), 100)`, which re-rendered this ENTIRE
  // 890-line route ten times a second for the whole betting window — measured at
  // ~43 DOM mutations/second, two thirds of them React re-touching the bet and
  // auto-cashout <input>s while the player was typing in them. The countdown now
  // owns its own timer inside <BettingCountdown> (see below), so the ticking
  // stays in the ~20 nodes that actually display it.

  // Keep the newest message pinned to the bottom of the chat log — a *contained*
  // scroll on the log element itself. scrollIntoView() would walk up and scroll
  // the page/rail too, which jumps the whole view on mobile. This never does.
  const scrollChatToEnd = useCallback(() => {
    const el = chatlogRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  useEffect(() => {
    const id = requestAnimationFrame(scrollChatToEnd);
    return () => cancelAnimationFrame(id);
  }, [g.chat, scrollChatToEnd]);
  // Jump to the newest message the moment the mobile "Chat" tab becomes visible
  // (the log grew off-screen while another tab was open, so g.chat didn't change).
  useEffect(() => {
    if (!narrow || tab !== 'chat') return;
    const id = requestAnimationFrame(scrollChatToEnd);
    return () => cancelAnimationFrame(id);
  }, [narrow, tab, scrollChatToEnd]);

  // THE TRUST DIAL (see hooks/useGame.js). This page is the main action screen:
  // if it paints dashes and zeros to someone arriving cold, the landing page's
  // promise dies here. Three honest presentations, never a bare "—".
  const live = g.link === 'live';
  const waiting = g.link === 'connecting';
  const offline = g.link === 'offline';

  const integrity =
    g.phase === 'running' ? Math.max(0, 100 - (g.multiplier - 1) * 14) : g.phase === 'crashed' ? 0 : 100;
  const integrityColor =
    integrity > 50 ? 'var(--pp-gold)' : integrity > 20 ? 'var(--pp-gold-deep)' : 'var(--pp-crash)';
  const potential = myBet && !myBet.cashedOut ? Math.floor(myBet.amount * g.multiplier) : 0;
  const roundWagered = g.roundPlayers.reduce((s, p) => s + p.amount, 0);
  // No rounds seen yet → the honest answer is the published redistribution, not
  // a dash. 90 % is a fact of the engine (1 − HOUSE_EDGE) and true before the
  // first round of the night has even been dealt.
  const avgMult = g.history.length
    ? formatMultiplier(g.history.reduce((s, h) => s + h.crashPoint, 0) / g.history.length)
    : null;
  const edgeRatio = Number.isFinite(g.houseEdge) ? g.houseEdge : 0.1;
  const edgeText = `${String(Math.round(edgeRatio * 1000) / 10).replace('.', ',')} %`;
  const rtpText = `${String(Math.round((1 - edgeRatio) * 1000) / 10).replace('.', ',')} %`;

  // Round to the market's decimal precision (0 for FCFA, 2 for € / R$).
  const roundAmt = useCallback((v) => {
    const f = 10 ** (loc.decimals || 0);
    return Math.round((Number(v) || 0) * f) / f;
  }, [loc.decimals]);
  // Cap by the tighter of the server limit and the market's own ceiling.
  const maxBet = Math.min(g.limits.maxBet ?? loc.maxBet ?? Infinity, loc.maxBet ?? Infinity);
  const clampMax = useCallback((v) => Math.min(maxBet, Math.max(0, roundAmt(v))), [maxBet, roundAmt]);
  const clampMin = useCallback((v) => Math.max(loc.minBet, roundAmt(v)), [loc.minBet, roundAmt]);
  // The stake + quick-picks stay editable at ALL times — a player preps the next
  // round's bet while the current one runs. Only the place-bet ACTION is gated to
  // the betting window (that lives in `action`, below). The auto-cashout target is
  // the one exception: while a bet is live in-flight, editing it would retarget the
  // running bet's client-side auto-out (and could fire an instant cashout), so it's
  // frozen only then — free to prep in every other phase.
  const autoLive = !!(myBet && !myBet.cashedOut && g.phase === 'running');

  // Keep the stake on the locale's A/B default until the player edits it.
  useEffect(() => {
    if (editedRef.current) return;
    setAmount(clampMax(loc.defaultBetResolved ?? loc.minBet));
  }, [loc.defaultBetResolved, loc.minBet, clampMax]);

  // Emit the A/B default-bet variant once per resolved market (analytics attribution).
  useEffect(() => {
    if (!loc.abVariant) return;
    const key = `${loc.abVariant}:${loc.country}`;
    if (abSent.current === key) return;
    abSent.current = key;
    track('ab_default_bet', {
      variant: loc.abVariant,
      default_bet: loc.defaultBetResolved,
      country: loc.country,
      currency: loc.currency,
    });
  }, [loc.abVariant, loc.country, loc.defaultBetResolved, loc.currency]);

  const shown = g.phase === 'crashed' ? g.crashPoint : g.multiplier;
  // Betting/idle get their own class with NO colour transition: after an instant
  // bust (1.00x, ~1 round in 10) the 0.25s crash-red -> gold transition was seen
  // holding red for ~3s into the betting window — a red "1.00x" over "PLACEZ
  // VOTRE MISE" reads as "this round already lost". Red belongs to the crash only.
  const multClass =
    g.phase === 'crashed'
      ? styles.multCrashed
      : g.phase === 'betting' || g.phase === 'idle'
      ? styles.multBet
      : g.multiplier >= 10
      ? styles.multHot
      : g.multiplier >= 2
      ? styles.multHigh
      : styles.multRun;

  const cashOutNow = useCallback(async () => {
    const res = isGuest ? demo.cashOut() : await g.cashOut();
    if (res?.ok) {
      play('cashout');
      const mult = formatMultiplier(res.multiplier);
      // The payoff frame. A toast alone gave a winner nothing to screenshot —
      // and a WhatsApp-first product with no shareable win moment is leaving
      // its cheapest growth channel on the floor. Fire-and-forget: a new object
      // is the trigger, so consecutive wins each get their own frame.
      //
      // Signed-in players ONLY. A guest's win already opens ConvertCta ("en vrai,
      // ce retrait aurait été pour vous" + one-tap signup), which is a better use
      // of that exact second for someone without an account. Firing both stacks
      // two celebrations and the modal simply covers the frame — verified by
      // screenshot. One moment per win: convert the guest, reward the member.
      // GUESTS GET IT TOO — and they are the ones who forward things.
      // This was gated to members on the reasoning that a guest's second is
      // better spent on the signup sheet. That was wrong twice over: the frame
      // is already built for demo (a `demo` prop, an "ENCAISSÉ · DÉMO" label and
      // share text that names the winnings as demo), so the gate made all of
      // that dead code; and a guest with no account is precisely the person
      // whose screenshot brings three more. Nothing is lost — showCta now
      // QUEUES behind the frame and opens the instant it finishes.
      winFlashRef.current = true;
      setWinFlash({ multiplier: mult, payout: money(res.payout), at: Date.now() });
      toast.success(isGuest ? dc.cashed(money(res.payout), mult) : `Encaissé · +${money(res.payout)} @ ${mult}`);
    } else if (res && res.ok === false && res.error) toast.error(errFr(res.error));
    return res;
  }, [g, demo, isGuest, dc, toast, money]);

  // A member's auto cash-out is settled by the SERVER on its own tick (see
  // roundEngine._settleAutoCashouts) — the same payoff moment plays here when
  // the confirmation lands, whether or not this tab was the one watching.
  const autoCashAt = g.autoCash?.at;
  useEffect(() => {
    if (!autoCashAt || isGuest || !g.autoCash) return;
    play('cashout');
    const mult = formatMultiplier(g.autoCash.multiplier);
    winFlashRef.current = true;
    setWinFlash({ multiplier: mult, payout: money(g.autoCash.payout), at: autoCashAt });
    toast.success(`Retrait auto · +${money(g.autoCash.payout)} @ ${mult}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCashAt]);

  // auto-cashout — GUESTS only. The demo wallet lives in this tab, so its stop
  // must too. A member's target travels with the bet and the server settles it;
  // firing a second, tab-side cash-out would only race it ("Déjà encaissé").
  useEffect(() => {
    if (!isGuest) return;
    if (g.phase !== 'running') {
      autoFired.current = false;
      return;
    }
    const ac = parseFloat(auto);
    if (myBet && !myBet.cashedOut && ac > 1 && g.multiplier >= ac && !autoFired.current) {
      autoFired.current = true;
      cashOutNow();
    }
  }, [g.multiplier, g.phase, myBet, auto, cashOutNow, isGuest]);

  const placeNow = useCallback(async () => {
    primeAudio(); // unlock audio inside the click gesture
    play('bet');
    const ac = parseFloat(auto);
    setBusy(true);
    const res = isGuest ? demo.placeBet(amount, ac > 1 ? ac : null) : await g.placeBet(amount, ac > 1 ? ac : null);
    setBusy(false);
    if (res?.ok) toast.info(isGuest ? dc.placed(money(amount)) : `Mise placée · ${money(amount)}`);
    else if (res && res.ok === false && res.error) toast.error(errFr(res.error));
  }, [amount, auto, g, demo, isGuest, dc, toast, money]);

  const refillDemo = useCallback(() => {
    demo.refill();
    toast.info(dc.refilled);
  }, [demo, dc, toast]);

  // ---- Conversion funnel: surface a localized CTA at demo emotional peaks ----
  // Assertive but not spammy: at most one modal per 2 rounds, once-only prompts
  // (milestone / exit) remembered across reloads, and a hard back-off after the
  // guest dismisses twice (the passive locked-winnings bar carries on regardless).
  // Returns TRUE only when the modal actually opened. Callers must not burn a
  // once-only flag on a `false` — see markSeen below.
  // `multStr` only feeds the guest SHARE text ("encaissé à 4.21× pour +X de
  // gains démo") — the headline copy has never used it and still doesn't.
  const showCta = useCallback(
    (variant, amountStr = '', multStr = '') => {
      const gate = ctaGate.current;
      if (cta) return false; // one at a time
      if (gate.dismissals >= 2 && variant !== 'exit' && variant !== 'locked') return false;
      if (demo.rounds - gate.lastShownRound < 2 && variant !== 'locked' && variant !== 'exit') return false;
      gate.lastShownRound = demo.rounds;

      // QUEUE BEHIND THE WIN FRAME.
      // Both used to fire off the same cash-out event in the same tick, so the
      // signup sheet opened ~120ms after a win and buried the branded frame for
      // its whole life. The win second is the product's only forward-able
      // moment — a WhatsApp-first cold start is a screenshot plan — so the
      // frame gets it alone, and the sheet opens the instant it finishes
      // (CashoutFlash onDone). Nothing is skipped, only ordered: the once-only
      // flags still mark as shown because we return true either way.
      if (winFlashRef.current) {
        pendingCta.current = { variant, amount: amountStr, mult: multStr };
        return true;
      }
      setCta({ variant, amount: amountStr, mult: multStr });
      return true;
    },
    [cta, demo.rounds]
  );

  const isSeen = useCallback((key) => !!ctaGate.current.seen[key], []);
  const markSeen = useCallback((key) => {
    const gate = ctaGate.current;
    if (gate.seen[key]) return false;
    gate.seen[key] = true;
    try {
      const saved = JSON.parse(localStorage.getItem(DEMO_KEYS.seen) || '{}');
      saved[key] = true;
      localStorage.setItem(DEMO_KEYS.seen, JSON.stringify(saved));
    } catch {}
    return true;
  }, []);

  // Fire a once-only prompt: only consume the "seen" flag if the modal really
  // opened. The old order (markSeen → showCta) burned the flag even when the
  // gate swallowed the CTA, so a guest who won on round 1 then lost on round 2
  // had `firstLoss` and `milestone` marked seen WITHOUT ever being shown them —
  // measured: seen={firstWin,firstLoss,milestone} after 7 rounds with only the
  // win prompt ever rendered. Two thirds of the funnel silently never fired.
  const showOnce = useCallback(
    (key, variant, amountStr = '', multStr = '') => {
      if (isSeen(key)) return false;
      if (!showCta(variant, amountStr, multStr)) return false;
      markSeen(key);
      return true;
    },
    [isSeen, showCta, markSeen]
  );

  // Hydrate remembered once-only prompts.
  useEffect(() => {
    try {
      ctaGate.current.seen = JSON.parse(localStorage.getItem(DEMO_KEYS.seen) || '{}');
    } catch {}
  }, []);

  // Peak 1 & 2 — react to each demo settle (win after a cashout, loss on crash).
  useEffect(() => {
    if (!isGuest || !demo.event) return;
    const gate = ctaGate.current;
    if (demo.event.id === gate.lastEventId) return;
    gate.lastEventId = demo.event.id;
    const ev = demo.event;
    if (ev.type === 'win') {
      const evMult = formatMultiplier(ev.multiplier);
      // First win always converts hardest; afterwards only notable wins (≥2×).
      if (!showOnce('firstWin', 'win', money(ev.amount), evMult) && isSeen('firstWin') && ev.multiplier >= 2)
        showCta('win', money(ev.amount), evMult);
    } else if (ev.type === 'loss') {
      // Don't pile on every crash — first loss, then sparingly.
      showOnce('firstLoss', 'loss', money(ev.amount));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo.event, isGuest]);

  // Peak 3 — milestone after enough demo rounds under the belt (once).
  useEffect(() => {
    if (!isGuest || demo.rounds < 5) return;
    showOnce('milestone', 'milestone');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo.rounds, isGuest]);

  // Peak 4 — exit intent (desktop pointer bolts for the tab bar), once.
  // `mouseout` also fires when the pointer crosses between two elements; only a
  // null relatedTarget means it genuinely left the document.
  useEffect(() => {
    if (!isGuest) return;
    const onLeave = (e) => {
      if (e.relatedTarget || e.clientY > 0 || demo.rounds < 1) return;
      showOnce('exit', 'exit');
    };
    document.addEventListener('mouseout', onLeave);
    return () => document.removeEventListener('mouseout', onLeave);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest, demo.rounds]);

  // Player-initiated ("Jouer pour de vrai" / the locked-winnings bar) — always
  // opens, never gated. Teases the locked pot only when there IS one.
  const openRealCta = useCallback(() => {
    setCta(demo.won > 0 ? { variant: 'locked', amount: money(demo.won) } : { variant: 'real', amount: '' });
  }, [demo.won, money]);

  const closeCta = useCallback(() => {
    ctaGate.current.dismissals += 1;
    setCta(null);
  }, []);
  const onConverted = useCallback(() => {
    setCta(null);
    // useAuth's onAuthStateChange picks up the new session; refresh server data.
    if (typeof window !== 'undefined') window.location.reload();
  }, []);

  const action = useMemo(() => {
    // A spinner that never stops is the cruellest empty state there is. Once we
    // know the room isn't answering, say it and offer the one useful action.
    if (offline)
      return { label: 'SALLE INJOIGNABLE — RÉESSAYER', disabled: false, variant: 'ghost', do: 'retry' };
    if (!g.connected) return { label: 'CONNEXION À LA SALLE…', disabled: true, variant: 'ghost', loading: true };
    if (g.phase === 'betting') {
      if (myBet) return { label: 'MISE PLACÉE ✓', disabled: true, variant: 'ghost', extra: styles.actionPlaced };
      // Guest out of virtual credits → free demo top-up instead of a dead end.
      if (isGuest && amount > balance)
        return { label: dc.refill, disabled: false, variant: 'ghost', do: 'refill' };
      return {
        label: `MISER · ${money(amount)}`,
        disabled: amount < loc.minBet || amount > balance,
        variant: 'gold',
        do: 'bet',
      };
    }
    if (g.phase === 'running') {
      if (myBet && !myBet.cashedOut)
        return { label: `ENCAISSER · ${money(potential)}`, disabled: false, variant: 'mint', extra: styles.actionCash, do: 'cash' };
      if (myBet?.cashedOut)
        return { label: `ENCAISSÉ @ ${formatMultiplier(myBet.multiplier)}`, disabled: true, variant: 'ghost', extra: styles.actionWon };
      return { label: 'TROP TARD — TOUR SUIVANT', disabled: true, variant: 'ghost' };
    }
    return { label: 'TOUR TERMINÉ', disabled: true, variant: 'ghost' };
  }, [g.connected, offline, g.phase, myBet, amount, balance, potential, loc.minBet, money, isGuest, dc]);

  const onAction = () => {
    if (busy) return;
    if (action.do === 'bet') placeNow();
    else if (action.do === 'cash') cashOutNow();
    else if (action.do === 'refill') refillDemo();
    else if (action.do === 'retry' && typeof window !== 'undefined') window.location.reload();
  };
  const sendChat = () => {
    if (chatText.trim()) {
      g.sendChat(chatText.trim());
      setChatText('');
    }
  };

  // "CONNEXION" forever is a lie once we know the room isn't answering. Name it.
  const phase =
    g.phase === 'idle' && offline
      ? { label: 'SALLE HORS LIGNE', tone: 'crash' }
      : PHASE[g.phase] || PHASE.idle;

  // ---- Shared panel bodies -------------------------------------------------
  // Rendered stacked (desktop global view) OR inside the mobile tab fallback —
  // exactly one instance is mounted at a time, so refs (chatlogRef) never collide.
  const playersBody = (
    <ul className={styles.list}>
      {g.roundPlayers.length === 0 && (
        <li className={styles.empty}>
          {offline
            ? 'Liste des joueurs indisponible — la salle ne répond pas.'
            : g.phase === 'betting'
              ? 'Les mises viennent d’ouvrir. Soyez le premier sur le pilier.'
              : 'Personne n’est encore monté sur ce tour.'}
        </li>
      )}
      {g.roundPlayers.map((p, i) => (
        <li key={i} className={uid && p.userId === uid ? styles.me : ''}>
          <span className={styles.fu}>{p.username}</span>
          {p.cashed ? (
            <span className={styles.fc}>
              {formatMultiplier(p.cashed)} · +{formatAmount(p.payout, loc)}
            </span>
          ) : (
            <span className={styles.fb}>{formatAmount(p.amount, loc)}</span>
          )}
        </li>
      ))}
    </ul>
  );

  const feedBody = (
    <ul className={styles.list}>
      {g.feed.length === 0 && (
        <li className={styles.empty}>
          {offline
            ? 'Flux en direct interrompu — il reprend dès la reconnexion.'
            : 'Chaque mise et chaque retrait de la salle apparaîtra ici, à la seconde.'}
        </li>
      )}
      {g.feed.map((f, i) => (
        <li key={i}>
          <span className={styles.fu}>{f.username}</span>
          {f.kind === 'cashout' ? (
            <span className={styles.fc}>
              encaissé {formatMultiplier(f.multiplier)} · +{formatAmount(f.payout, loc)}
            </span>
          ) : (
            <span className={styles.fb}>mise {formatAmount(f.amount, loc)}</span>
          )}
        </li>
      ))}
    </ul>
  );

  const historyBody = (
    <div className={styles.histgrid}>
      {g.history.length === 0 && (
        <span className={styles.empty}>
          {offline
            ? 'Historique indisponible tant que la salle ne répond pas.'
            : 'Salle fraîche : le premier pilier de la session s’affiche ici dès la fin du tour.'}
        </span>
      )}
      {g.history.map((h, i) => (
        <span key={i} className={`${styles.hchip} ${tierClass(h.crashPoint)}`}>
          {formatMultiplier(h.crashPoint)}
        </span>
      ))}
    </div>
  );

  const chatBody = (
    <div className={styles.chat}>
      <div className={styles.chatlog} ref={chatlogRef}>
        {g.chat.length === 0 ? (
          <div className={styles.empty}>
            {offline
              ? 'Chat hors ligne — vos messages repartiront à la reconnexion.'
              : 'Le chat est calme. Ouvrez le bal.'}
          </div>
        ) : (
          g.chat.map((c, i) => (
            <div key={i} className={styles.msg}>
              <span className={styles.fu}>{c.username}</span> {c.text}
            </div>
          ))
        )}
      </div>
      <div className={styles.chatin}>
        <input
          value={chatText}
          onChange={(e) => setChatText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              sendChat();
            }
          }}
          placeholder="Message…"
          maxLength={200}
          aria-label="Écrire un message dans le chat"
          autoComplete="off"
          enterKeyHint="send"
        />
        <Button variant="ghost" size="sm" onClick={sendChat} disabled={!chatText.trim()}>
          Envoyer
        </Button>
      </div>
    </div>
  );

  return (
    <main className={styles.play}>
      {/* ---- HARD 18+ gate: the demo must not open to a minor. Guests only —
             members already passed the age check at signup. Persisted, so a
             returning adult is never nagged. ---- */}
      {isGuest && <AgeGate active={isGuest} onCleared={onAgeCleared} />}

      {/* ---- FIRST RUN: the 3-beat coach. Skippable, non-blocking, once. ---- */}
      <FirstRunCoach
        ready={coachReady}
        betPlaced={!!myBet}
        onHelp={() => setHowOpen(true)}
      />
      <HowToPlay open={howOpen} onClose={() => setHowOpen(false)} />

      {/* The shareable payoff frame — fires on every successful cash-out.
          `code` is what turns a screenshot into an ATTRIBUTED click: without it
          the frame still shares, but on the bare domain (see lib/share). */}
      <CashoutFlash
        win={winFlash}
        code={profile?.referral_code || ''}
        demo={isGuest}
        onDone={() => {
          setWinFlash(null);
          // The frame is done — hand the screen to the conversion sheet that
          // queued behind it (if any). This is the whole ordering: win, then ask.
          winFlashRef.current = false;
          const q = pendingCta.current;
          if (q) {
            pendingCta.current = null;
            setCta(q);
          }
        }}
      />

      {/* ---- Top bar ---- */}
      <header className={styles.topbar}>
        <div className={styles.brandGroup} ref={menuRef}>
          <button
            type="button"
            className={`${styles.menuBtn} ${menuOpen ? styles.menuBtnOpen : ''}`}
            aria-label="Menu de navigation"
            aria-haspopup="true"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span className={styles.burger} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </button>
          <Link href="/" className={styles.brand} aria-label="PillarPayout — accueil">
            <PillarMark size={28} />
            <span className={styles.brandName}>
              PILLAR<b>PAYOUT</b>
            </span>
          </Link>

          {menuOpen && (
            <nav className={styles.navMenu} aria-label="Navigation du jeu">
              {NAV.map((n) => (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`${styles.navLink} ${isActive(n.href) ? styles.navLinkActive : ''}`}
                  aria-current={isActive(n.href) ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {n.label}
                </Link>
              ))}
              {/* The permanent "how do I play this" escape hatch, reachable from
                  the top of the screen — on a phone the bet console (which
                  carries the same link) is below the fold. */}
              <button
                type="button"
                className={`${styles.navLink} ${styles.navHelp}`}
                onClick={() => {
                  setMenuOpen(false);
                  setHowOpen(true);
                }}
              >
                Comment jouer
              </button>
              {/* Same action as the top-bar icon, but labelled — the icon alone
                  is discoverable by nobody on their first session. */}
              <button type="button" className={styles.navShare} onClick={onInvite}>
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="18" cy="5" r="3" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="19" r="3" />
                  <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
                </svg>
                Inviter un ami
              </button>
            </nav>
          )}
        </div>

        <div className={styles.topMid}>
          {/* When the room is down the Badge beside this already says so — a
              second "SALLE HORS LIGNE" here just doubles the bad news. Carry the
              standing fact instead: the edge never moves, connected or not. */}
          <span className={styles.round}>
            {g.roundId ? (
              <>
                TOUR <b>#{g.roundId}</b>
              </>
            ) : offline ? (
              <>
                AVANTAGE MAISON <b>{edgeText}</b>
              </>
            ) : (
              <>
                TOUR <b className={styles.skelVal} aria-label="en attente du premier tour" />
              </>
            )}
          </span>
          <Badge tone={phase.tone} dot>
            {phase.label}
          </Badge>
        </div>

        <div className={styles.topRight}>
          {/* The DÉMO chip lives NEXT TO THE MONEY it qualifies, not in the
              centre group — `.topMid` is display:none below 900px, which on a
              390px phone (the home market's device) left a guest looking at a
              gold balance with no mode marker at all. Here it survives every
              breakpoint and reads as one unit with "SOLDE DÉMO". */}
          {isGuest && (
            <span className={styles.demoTag} title={dc.virtualNote}>
              {dc.demo}
            </span>
          )}
          {/* One tap, prefilled, never nagging: the only growth control on the
              board, and it never announces itself.
              MEMBERS ONLY in the bar — not gatekeeping, arithmetic. At 390px a
              guest's row already carries the DÉMO chip, and a sixth 44px target
              overflows the bar on the exact device 90% of this market uses.
              Guests keep the same action, labelled, in the menu below, plus the
              share row on their demo-win CTA. Only a member has a code to give
              away anyway — a guest's link cannot be attributed to them. */}
          {!isGuest && (
            <button
              type="button"
              className={styles.shareBtn}
              onClick={onInvite}
              aria-label="Inviter un ami — partager mon lien"
              title="Inviter un ami"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="18" cy="5" r="3" />
                <circle cx="6" cy="12" r="3" />
                <circle cx="18" cy="19" r="3" />
                <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className={styles.fairBtn}
            onClick={() => setFairOpen(true)}
            title="Équité prouvable — le hash est publié avant le tour"
          >
            🔒<span>{g.serverSeedHash ? `${g.serverSeedHash.slice(0, 8)}…` : 'Équité'}</span>
          </button>
          <button
            type="button"
            className={`${styles.muteBtn} ${muted ? styles.muteBtnOff : ''}`}
            onClick={onToggleMute}
            aria-pressed={muted}
            aria-label={muted ? 'Activer le son' : 'Couper le son'}
            title={muted ? 'Activer le son' : 'Couper le son'}
          >
            {muted ? '🔇' : '🔊'}
          </button>
          <span className={styles.conn} title={g.connected ? 'Connecté' : 'Reconnexion…'}>
            <span className={`${styles.dot} ${g.connected ? styles.dotOn : styles.dotOff}`} />
          </span>
          <div className={`${styles.balance} ${isGuest ? styles.balanceDemo : ''}`} aria-label={isGuest ? dc.balanceLabel : 'Solde'}>
            <b className="pp-mono">{money(balance)}</b>
            <small>{isGuest ? dc.balanceLabel : 'SOLDE'}</small>
          </div>
        </div>
      </header>

      {/* ---- Link banner ----
             The one thing a cold visitor deserves when the table is silent: a
             plain statement of what is happening, what is unaffected, and a
             button. Never a screen of dashes with "HORS LIGNE" in a corner. */}
      {offline && (
        <div className={styles.linkBanner} role="status">
          <span className={styles.linkDot} aria-hidden="true" />
          <p>
            <b>La table ne répond pas.</b> Nous nous reconnectons automatiquement. Votre solde et
            vos mises sont intacts — et l’équité ne dépend d’aucune connexion : {edgeText} d’avantage
            maison, chaque tour scellé en SHA-256 avant la première mise.
          </p>
          <button
            type="button"
            className={styles.linkRetry}
            onClick={() => typeof window !== 'undefined' && window.location.reload()}
          >
            Réessayer
          </button>
        </div>
      )}

      {/* ---- Board ---- */}
      <div className={styles.board}>
        {/* LEFT — bet console */}
        <aside className={`${styles.panel} ${styles.console}`}>
          {/* The permanent "comment jouer" affordance. The first-run coach fires
              once; this never goes away, and it sits on the panel a confused
              newcomer is already staring at. Copy comes from /support. */}
          <div className={styles.panelHeadRow}>
            <h2 className={styles.panelHead}>Placez votre mise</h2>
            <button
              type="button"
              className={styles.howBtn}
              onClick={() => setHowOpen(true)}
              aria-haspopup="dialog"
            >
              <span className={styles.howIcon} aria-hidden="true">?</span>
              <span className={styles.howLabel}>Comment jouer</span>
            </button>
          </div>

          <label className={styles.fieldLabel}>Montant de la mise</label>
          <div className={styles.stepper} data-coach="stake">
            <button
              type="button"
              aria-label="Diminuer"
              onClick={() => setAmt((a) => clampMin(a - loc.step))}
            >
              −
            </button>
            <input
              type="number"
              inputMode="numeric"
              step={loc.step}
              value={amount}
              onChange={(e) => setAmt(clampMax(Number(e.target.value)))}
              aria-label="Montant de la mise"
            />
            <span className={styles.suffix}>{loc.symbol}</span>
            <button
              type="button"
              aria-label="Augmenter"
              onClick={() => setAmt((a) => clampMax(a + loc.step))}
            >
              +
            </button>
          </div>

          <div className={styles.quicks}>
            {quicks.map((q) => (
              <button
                key={q}
                type="button"
                className={`${styles.chip} ${amount === q ? styles.chipOn : ''}`}
                onClick={() => setAmt(clampMax(q))}
              >
                {formatAmount(q, loc)}
              </button>
            ))}
          </div>
          <div className={styles.mod}>
            <button type="button" className={styles.chip} onClick={() => setAmt((a) => clampMax(a * 2))}>
              ×2
            </button>
            <button type="button" className={styles.chip} onClick={() => setAmt((a) => clampMin(roundAmt(a / 2)))}>
              ½
            </button>
          </div>

          <label className={styles.fieldLabel}>Retrait auto (×)</label>
          <div className={styles.autoRow}>
            <input
              className={styles.autoIn}
              type="number"
              step="0.1"
              min="1.01"
              placeholder="2.00"
              value={auto}
              onChange={(e) => setAuto(e.target.value)}
              disabled={autoLive}
              aria-label="Retrait automatique (multiplicateur)"
            />
            <span className={styles.autoChips}>
              {AUTO_PRESETS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={styles.autoChip}
                  onClick={() => setAuto(String(v))}
                  disabled={autoLive}
                >
                  {v}×
                </button>
              ))}
            </span>
          </div>

          {myBet && (
            <div className={`${styles.mybet} ${myBet.cashedOut ? styles.mybetWon : ''}`}>
              <span>{myBet.cashedOut ? 'ENCAISSÉ' : 'MISE ACTIVE'}</span>
              <b>{money(myBet.amount)}</b>
              {myBet.cashedOut ? (
                <em>@ {formatMultiplier(myBet.multiplier)}</em>
              ) : (
                <em>→ {money(potential)}</em>
              )}
            </div>
          )}

          {/* The dock is what pins on a phone (see .actionDock); elsewhere it is
              a plain wrapper and the button lays out exactly as before. */}
          <div className={styles.actionDock}>
            <Button
              variant={action.variant}
              size="lg"
              block
              loading={action.loading || busy}
              disabled={action.disabled}
              onClick={onAction}
              className={`${styles.action}${action.extra ? ` ${action.extra}` : ''}`}
              data-coach="action"
            >
              {action.label}
            </Button>
          </div>

          {lastResult && (
            <div className={`${styles.result} ${lastResult.type === 'win' ? styles.resultWin : styles.resultLoss}`}>
              {lastResult.type === 'win'
                ? `GAGNÉ +${money(lastResult.amount)} @ ${formatMultiplier(lastResult.multiplier)}`
                : `PERDU −${money(lastResult.amount)}`}
            </div>
          )}

          {/* Locked demo winnings teaser — a standing nudge that never nags. */}
          {isGuest && demo.won > 0 && (
            <button type="button" className={styles.lockedBar} onClick={openRealCta}>
              <span className={styles.lockedIcon} aria-hidden="true">🔒</span>
              <span className={styles.lockedText}>
                <b>{dc.lockedBar(money(demo.won))}</b>
                <em>{dc.lockedBarSub}</em>
              </span>
              <span className={styles.lockedCta}>{dc.lockedBarCta}</span>
            </button>
          )}

          <div className={styles.spacer} />
          {isGuest ? (
            <>
              {/* Before the guest has won anything there is nothing to unlock —
                  the 'locked' copy would read "0 FCFA de gains démo vous
                  attendent". Sell the switch itself instead. */}
              <button type="button" className={styles.recharge} onClick={() => openRealCta()}>
                {dc.playReal} →
              </button>
              <p className={styles.virtualNote}>{dc.virtualNote}</p>
            </>
          ) : (
            <Link href="/wallet" className={styles.recharge}>
              ＋ Recharger le solde
            </Link>
          )}
        </aside>

        {/* CENTER — stage */}
        <section className={styles.stageCol}>
          <div className={styles.stage} data-coach="tower">
            {/* The stage is a modest box, not the whole viewport — it can afford
                a touch more resolution than the landing hero, but never the raw
                dpr of a 2× laptop panel. */}
            <Tower3D multiplier={g.multiplier} phase={g.phase} crashPoint={g.crashPoint} dprCap={1.5} />

            {/* THE IMPACT — a shockwave across the stage the instant the tower
                falls. The canvas already collapses, but nothing outside it moved,
                so a crash landed as a state change rather than an event you feel.
                Keyed by roundId: React mounts a fresh node every round, which is
                what makes the one-shot animation replay on EVERY crash instead of
                firing once and staying dead for the rest of the session. */}
            {g.phase === 'crashed' && <span key={g.roundId} className={styles.crashImpact} aria-hidden="true" />}

            <div className={styles.readout}>
              <div className={`${styles.mult} ${multClass}`}>
                {(shown ?? 1).toFixed(2)}
                <span>×</span>
              </div>
              <div className={styles.sub}>
                {g.phase === 'betting' && <span className={styles.subBetting}>PLACEZ VOTRE MISE</span>}
                {g.phase === 'running' && <span className={styles.subRunning}>↑ ÇA MONTE — ENCAISSEZ AVANT LA CHUTE</span>}
                {g.phase === 'crashed' && <span className={styles.subCrashed}>LA TOUR S'EST EFFONDRÉE</span>}
                {g.phase === 'idle' && (
                  <span className={styles.subIdle}>
                    {offline ? 'SALLE INJOIGNABLE — NOUVELLE TENTATIVE…' : 'CONNEXION À LA SALLE…'}
                  </span>
                )}
              </div>
            </div>

            {g.phase === 'betting' && (
              <BettingCountdown
                roundStartedAt={g.roundStartedAt}
                bettingMs={g.bettingMs}
                players={g.roundPlayers.length}
              />
            )}

            <div className={styles.gauge} aria-hidden="true">
              <span className={styles.gaugeLabel}>Intégrité</span>
              <div className={styles.gaugeCol}>
                <div className={styles.gaugeTrack}>
                  <div className={styles.gaugeFill} style={{ height: `${integrity}%`, background: integrityColor }} />
                </div>
                <span className={styles.gaugeVal}>{Math.round(integrity)}%</span>
              </div>
            </div>
          </div>

          {/* The results tape. Real crash points only — never a canned strip.
              With none yet it holds its shape as a skeleton (connecting) or
              states plainly why it is empty (offline / fresh room). */}
          <div className={styles.histbar}>
            {g.history.length > 0 ? (
              g.history.slice(0, 20).map((h, i) => (
                <span key={i} className={`${styles.hchip} ${tierClass(h.crashPoint)}`}>
                  {formatMultiplier(h.crashPoint)}
                </span>
              ))
            ) : offline ? (
              <span className={styles.histNote}>
                Historique indisponible tant que la salle ne répond pas — il revient intact à la
                reconnexion, chaque tour restant vérifiable.
              </span>
            ) : waiting ? (
              [40, 52, 46, 58, 44, 50, 62, 46].map((w, i) => (
                <span key={i} className={styles.hchipSkel} style={{ width: w }} aria-hidden="true" />
              ))
            ) : (
              <span className={styles.histNote}>
                Salle fraîche : le premier pilier de la session s’affiche ici dès la fin du tour.
              </span>
            )}
          </div>
        </section>

        {/* RIGHT — social rail. Desktop = everything at once; mobile = tabs. */}
        <aside className={`${styles.panel} ${styles.rail}`}>
          {/* THE STATS RAIL. Live figures only while the socket vouches for
              them; while it doesn't, published constants that are true with or
              without a connection. A "0" that means "we don't know" is a lie,
              and a "—" is worse — it reads as a broken build. */}
          <div className={styles.stats}>
            {live ? (
              <>
                <StatTile
                  label="En ligne"
                  value={formatNumber(g.connectedPlayers)}
                  sub={g.connectedPlayers > 1 ? 'sur la table' : 'vous, pour l’instant'}
                  tone="plain"
                />
                <StatTile
                  label="Ce tour"
                  value={formatNumber(g.roundPlayers.length)}
                  sub={g.roundPlayers.length > 1 ? 'joueurs engagés' : g.roundPlayers.length === 1 ? 'joueur engagé' : 'personne encore'}
                  tone="plain"
                />
                {/* A zero here is TRUE — the round really has no stake yet. Give
                    it a sub-line that invites instead of one that indicts. */}
                <StatTile
                  label="Misé"
                  value={roundWagered > 0 ? formatAmount(roundWagered, loc) : '0'}
                  sub={roundWagered > 0 ? loc.symbol : 'soyez le premier'}
                  tone="gold"
                />
                <StatTile
                  label={avgMult ? 'Moy ×' : 'Redistribué'}
                  value={avgMult || rtpText}
                  sub={avgMult ? `${g.history.length} tours` : 'RTP publié'}
                  tone="plain"
                />
              </>
            ) : (
              <>
                <StatTile
                  label="Salle"
                  value={waiting ? 'Connexion' : 'Hors ligne'}
                  sub={waiting ? 'quelques secondes' : 'nouvelle tentative…'}
                  tone="plain"
                  className={styles.statWord}
                />
                <StatTile label="Avantage" value={edgeText} sub="maison, publié" tone="gold" />
                <StatTile label="Redistribué" value={rtpText} sub="RTP publié" tone="plain" />
                <StatTile label="Équité" value="SHA-256" sub="scellé par tour" tone="plain" />
              </>
            )}
          </div>

          {narrow ? (
            /* ---- Mobile fallback: one pane at a time ---- */
            <>
              <Tabs items={TABS} value={tab} onChange={setTab} full ariaLabel="Panneau social" />
              <div className={styles.pane}>
                {tab === 'players' && playersBody}
                {tab === 'live' && feedBody}
                {tab === 'history' && historyBody}
                {tab === 'chat' && chatBody}
              </div>
            </>
          ) : (
            /* ---- Desktop global view: players + feed + chat, all live ---- */
            <div className={styles.stack}>
              <section className={styles.stackPanel}>
                <header className={styles.stackHead}>
                  <span>Joueurs · ce tour</span>
                  <b className={styles.stackCount}>
                    {live ? formatNumber(g.roundPlayers.length) : waiting ? 'connexion…' : 'hors ligne'}
                  </b>
                </header>
                <div className={styles.stackBody}>{playersBody}</div>
              </section>

              <section className={styles.stackPanel}>
                <header className={styles.stackHead}>
                  <span>Direct</span>
                  <b className={`${styles.stackCount} ${live ? styles.stackCountLive : ''}`}>
                    {live ? 'en direct' : waiting ? 'connexion…' : 'hors ligne'}
                  </b>
                </header>
                <div className={styles.stackBody}>{feedBody}</div>
              </section>

              <section className={`${styles.stackPanel} ${styles.stackChatPanel}`}>
                <header className={styles.stackHead}>
                  <span>Chat</span>
                  <b className={styles.stackCount}>
                    {live ? formatNumber(g.connectedPlayers) : waiting ? 'connexion…' : 'hors ligne'}
                  </b>
                </header>
                {chatBody}
              </section>
            </div>
          )}
        </aside>
      </div>

      {/* ---- Provably-fair modal ---- */}
      <Modal
        open={fairOpen}
        onClose={() => setFairOpen(false)}
        title="Équité prouvable"
        footer={
          <Button variant="ghost" block onClick={() => setFairOpen(false)}>
            Fermer
          </Button>
        }
      >
        <p className={styles.fairNote}>
          Le hash de la graine serveur est publié <b>avant</b> chaque tour. Après le crash, la graine est révélée :
          hachez-la en SHA-256 et comparez-la au hash pour confirmer qu’aucun tour n’a été truqué.
        </p>
        <div className={styles.fairRow}>
          <span className={styles.fairKey}>Tour</span>
          <span className={`${styles.fairVal} ${g.roundId ? '' : styles.fairValDim}`}>
            {g.roundId ? `#${g.roundId}` : 'à l’ouverture du prochain tour'}
          </span>
        </div>
        <div className={styles.fairRow}>
          <span className={styles.fairKey}>Hash engagé (avant le tour)</span>
          <span
            className={`${styles.fairVal} ${g.serverSeedHash ? styles.fairValGold : styles.fairValDim}`}
          >
            {g.serverSeedHash || 'Publié avant la première mise'}
          </span>
        </div>
        <div className={styles.fairRow}>
          <span className={styles.fairKey}>Graine révélée (après le crash)</span>
          <span className={`${styles.fairVal} ${g.serverSeed ? '' : styles.fairValDim}`}>
            {g.serverSeed || 'Révélée à la fin du tour'}
          </span>
        </div>
        <div className={styles.fairRow}>
          <span className={styles.fairKey}>Avantage maison</span>
          <span className={styles.fairVal}>{((g.houseEdge ?? 0) * 100).toFixed(1).replace('.', ',')} %</span>
        </div>
      </Modal>

      {/* ---- Demo → signup conversion CTA (guests only) ---- */}
      {isGuest && (
        <ConvertCta
          open={!!cta}
          variant={cta?.variant || 'win'}
          amount={cta?.amount || ''}
          mult={cta?.mult || ''}
          loc={loc}
          onClose={closeCta}
          onConverted={onConverted}
        />
      )}
    </main>
  );
}
