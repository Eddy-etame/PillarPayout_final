import crypto from 'node:crypto';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { config, isOriginAllowed } from './config.js';
import { DemoWallet } from './wallet.js';
import { SupabaseWallet } from './supabaseWallet.js';
import { RoundEngine } from './roundEngine.js';
import { getSupabaseAdmin, verifyAccessToken } from './supabase.js';
import { attachPersistence } from './persistence.js';

// ── Socket abuse guards (audit #15 + #29/#30) ────────────────────────────────
// Per-event token buckets. Each is a self-contained in-memory limiter; `consume`
// deducts a point and throws once the bucket is empty for the window, which we
// translate into a clean 'rate_limited' error rather than a crash or a hang.
const limiters = {
  bet: new RateLimiterMemory(config.rateLimits.bet),
  cashout: new RateLimiterMemory(config.rateLimits.cashout),
  balance: new RateLimiterMemory(config.rateLimits.balance),
  chat: new RateLimiterMemory(config.rateLimits.chat),
  connection: new RateLimiterMemory(config.rateLimits.connection),
};

// True if the action is allowed; false once the per-key bucket is exhausted.
export async function allow(name, key) {
  try {
    await limiters[name].consume(String(key));
    return true;
  } catch {
    return false;
  }
}

// Server-side HTML escape for chat — a flooded/hostile client can never inject
// markup into another player's DOM through the broadcast.
export function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

// A bet amount must be a finite, positive number. Exact min/max range stays with
// the engine so its disclosed "between X and Y" message is preserved.
export function isValidAmount(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0;
}

// A client seed, when present, must be a bounded string (commit-reveal entropy —
// never a giant blob used to exhaust memory/hashing).
export function isValidClientSeed(v) {
  return v == null || (typeof v === 'string' && v.length > 0 && v.length <= config.clientSeedMaxLen);
}

// Attaches the authoritative crash game (engine + wallet + audit persistence +
// all socket handlers) to an existing Socket.IO server. This is the single
// source of truth used by BOTH the standalone game-server AND the merged
// Next.js custom server (one host, one link).
//
// Money backend gate: use the authoritative Supabase wallet only in production
// (or when GAME_SUPABASE=1). Locally it stays in demo mode with guest identities
// so the game runs on one process without a live database.
export function attachGameServer(io) {
  const rawAdmin = getSupabaseAdmin();
  const wantsSupabase = process.env.NODE_ENV === 'production' || process.env.GAME_SUPABASE === '1';

  // FAIL CLOSED. Previously this line was `!!rawAdmin && wantsSupabase`, so a
  // production boot with a missing/typo'd SUPABASE_SERVICE_ROLE_KEY silently
  // degraded to the DEMO wallet AND the guest-identity branch below — which
  // accepts `handshake.auth.userId` verbatim. Proven by probe: an attacker
  // connecting as another user's id placed a bet on that account
  // (balance 5000 -> 4500). Harmless with fake money; catastrophic the moment
  // real balances are served by a misconfigured deploy. One missing env var
  // must never be the difference between "authenticated" and "anyone is anyone",
  // so we refuse to start instead of running an unauthenticated money server.
  if (wantsSupabase && !rawAdmin) {
    throw new Error(
      '[attach] refusing to start: real-money mode requires Supabase admin credentials ' +
        '(SUPABASE_SERVICE_ROLE_KEY + NEXT_PUBLIC_SUPABASE_URL). Set them, or run demo mode ' +
        'explicitly with NODE_ENV!=production and GAME_SUPABASE unset.'
    );
  }
  const admin = wantsSupabase ? rawAdmin : null;

  const wallet = admin
    ? new SupabaseWallet(admin, {
        onSync: (userId, balance) => io.to(`user:${userId}`).emit('balance:sync', { balance }),
      })
    : new DemoWallet(config.demoStartBalance);

  const engine = new RoundEngine(wallet);
  attachPersistence(engine, admin, {
    houseEdge: config.houseEdge,
    onRecorded: (roundId, recordedId) => engine.recordedAs(roundId, recordedId),
  });

  const room = () => io.to('game');
  engine.on('betting', (d) => room().emit('round:betting', d));
  engine.on('running', (d) => room().emit('round:running', d));
  engine.on('tick', (d) => room().emit('tick', d));
  engine.on('crashed', (d) => room().emit('round:crashed', d));
  engine.on('bet', (d) => room().emit('feed:bet', d));
  engine.on('cashout', (d) => {
    room().emit('feed:cashout', d);
    // An automatic cash-out was settled by the server, not requested by the
    // player's socket — tell that player directly, with the new balance.
    if (d.auto) {
      freshenBalance(d.userId, wallet.get(d.userId));
      io.to(`user:${d.userId}`).emit('cashout:auto', {
        multiplier: d.multiplier,
        payout: d.payout,
        capped: d.capped,
        balance: wallet.get(d.userId),
        roundId: d.roundId,
      });
    }
  });

  const broadcastStats = () => room().emit('stats', { players: io.engine.clientsCount });

  // Brief authoritative-balance cache. `balance` (and the load on connect) hit a
  // Supabase RPC; without this a flood of `balance` emits amplifies 1:1 into DB
  // calls (DB-amplification DoS). We collapse them to one RPC per user per
  // window and invalidate the moment a bet/cashout moves the balance.
  const balanceCache = new Map(); // userId -> { balance, ts }
  const readBalance = async (userId) => {
    const now = Date.now();
    const hit = balanceCache.get(userId);
    if (hit && now - hit.ts < config.balanceCacheMs) return hit.balance;
    if (wallet.load) await wallet.load(userId);
    const balance = wallet.get(userId);
    balanceCache.set(userId, { balance, ts: now });
    return balance;
  };
  const freshenBalance = (userId, balance) => {
    if (typeof balance === 'number') balanceCache.set(userId, { balance, ts: Date.now() });
    else balanceCache.delete(userId);
  };

  // Handshake gate: pin CORS to the allowlist (defense in depth — enforced here
  // regardless of the host server's engine.io CORS config) and throttle the
  // per-IP connection rate so a socket-churn flood can't spin up unbounded auth.
  io.use(async (socket, next) => {
    const origin = socket.handshake.headers?.origin;
    const host = socket.handshake.headers?.host;
    if (!isOriginAllowed(origin, host)) return next(new Error('origin_not_allowed'));
    const ip =
      socket.handshake.headers?.['x-forwarded-for']?.split(',')[0]?.trim() ||
      socket.handshake.address ||
      'unknown';
    if (!(await allow('connection', ip))) return next(new Error('rate_limited'));
    next();
  });

  // Identify the user from their Supabase JWT (prod) or a guest id (local demo).
  //
  // No token (a visitor, or a member whose token expired) is a SPECTATOR, not a
  // refusal. The room is public: the homepage tower and the guest demo wallet
  // both ride the live rounds, so refusing the socket blanked the whole site to
  // "salle hors ligne" for everyone not signed in. A spectator gets a random id
  // in its own `spectator:` keyspace, never joins a `user:` room, never loads a
  // wallet, and every money/chat event is refused below — it can watch the
  // rounds and nothing else.
  io.use(async (socket, next) => {
    if (admin) {
      const token = socket.handshake.auth?.token;
      const user = token ? await verifyAccessToken(admin, token) : null;
      if (!user) {
        socket.data.spectator = true;
        socket.data.userId = 'spectator:' + crypto.randomBytes(6).toString('hex');
        socket.data.username = 'spectateur';
        return next();
      }
      socket.data.userId = user.id;
      socket.data.username =
        user.user_metadata?.username || user.email?.split('@')[0] || `player_${user.id.slice(0, 8)}`;
      try {
        await wallet.load(user.id);
      } catch (e) {
        console.error(`[auth] wallet load failed for ${user.id}: ${e?.message || e}`);
        return next(new Error('wallet_unavailable'));
      }
    } else {
      // Demo mode: identity is self-asserted, so NAMESPACE it. Without the
      // prefix a client could claim a real account's id (a Supabase UUID) and,
      // on any build where a real wallet is reachable, address someone else's
      // balance. Forcing every self-asserted id into the `guest:` keyspace makes
      // that structurally impossible — a guest can only ever collide with
      // another guest, never with an authenticated account.
      const claimed = String(socket.handshake.auth?.userId || '').slice(0, 40);
      const safe = claimed.replace(/[^a-zA-Z0-9_-]/g, '');
      const uid = 'guest:' + (safe || crypto.randomBytes(4).toString('hex'));
      socket.data.userId = uid;
      socket.data.username = String(socket.handshake.auth?.username || safe || uid).slice(0, 24);
    }
    next();
  });

  io.on('connection', (socket) => {
    const { userId, username, spectator } = socket.data;
    socket.join('game');
    if (!spectator) socket.join(`user:${userId}`);
    broadcastStats();

    // Every money or identity event goes through here first. A spectator has no
    // account behind it, so the answer is a clean refusal the client can turn
    // into "connectez-vous", never a wallet call on a made-up id.
    const refuseSpectator = (cb) => {
      if (!spectator) return false;
      cb?.({ ok: false, error: 'auth_required' });
      return true;
    };

    socket.emit('hello', {
      userId,
      username,
      spectator: !!spectator,
      balance: spectator ? null : wallet.get(userId),
      snapshot: engine.snapshot(),
      // Disclosed caps: bet range plus the liquidity/exposure protection so the
      // per-win multiplier ceiling and per-round payout cap are public, not hidden.
      limits: {
        minBet: config.minBet,
        maxBet: config.maxBet,
        maxWinMult: config.maxWinMult,
        maxRoundExposure: config.maxRoundExposure,
      },
      houseEdge: config.houseEdge,
      players: io.engine.clientsCount,
    });

    socket.on('disconnect', () => broadcastStats());

    socket.on('bet', async (payload, cb) => {
      if (refuseSpectator(cb)) return;
      if (!(await allow('bet', userId))) return cb?.({ ok: false, error: 'rate_limited' });
      if (!isValidAmount(payload?.amount)) return cb?.({ ok: false, error: 'invalid_amount' });
      if (!isValidClientSeed(payload?.clientSeed)) return cb?.({ ok: false, error: 'invalid_client_seed' });
      try {
        const r = await engine.placeBet(userId, Number(payload.amount), {
          username,
          clientSeed: payload?.clientSeed,
          autoCashout: payload?.autoCashout,
        });
        freshenBalance(userId, r?.balance); // debit changed the balance
        cb?.({ ok: true, ...r });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('cashout', async (_p, cb) => {
      if (refuseSpectator(cb)) return;
      if (!(await allow('cashout', userId))) return cb?.({ ok: false, error: 'rate_limited' });
      try {
        const r = engine.cashOut(userId);
        freshenBalance(userId, r?.balance); // credit changed the balance
        cb?.({ ok: true, ...r });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('balance', async (_p, cb) => {
      if (refuseSpectator(cb)) return;
      if (!(await allow('balance', userId))) return cb?.({ ok: false, error: 'rate_limited' });
      try {
        cb?.({ ok: true, balance: await readBalance(userId) });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('chat', async (payload) => {
      if (spectator) return;
      if (!(await allow('chat', userId))) return;
      const text = escapeHtml(String(payload?.text || '').trim().slice(0, config.chatMaxLen));
      if (!text) return;
      room().emit('chat', { userId, username, text, ts: Date.now() });
    });
  });

  // A host that slept must not wake as an empty room: resume the public record
  // (history strip + round counter) from the database. Players already
  // connected receive the strip again if it lands after the room opened.
  if (admin) {
    resumeRoom(engine, admin, { onBackfill: (history) => room().emit('round:history', { history }) }).catch((e) =>
      console.error(`[restore] room open failed: ${e?.message || e}`)
    );
  } else {
    engine.start();
  }
  return { engine, wallet, usingSupabase: !!admin };
}

// Measured 2026-12-17: the same query takes 0.3 s warm and 0.9 s cold on a
// desktop, but a free Render instance (a tenth of a CPU, warming Next.js at the
// same moment) ran past the old 2.5 s cut-off and woke as "TOUR #1", empty.
// So the room waits a few seconds at most, then opens either way and lets the
// record land late: the first answer is still used, and failures are retried.
const BOOT_WAIT_MS = 6000;
const QUERY_TIMEOUT_MS = 30000;
const RETRY_DELAYS_MS = [15000, 60000, 180000];

/**
 * Opens the room with its persisted record. Waits up to `bootWaitMs` for the
 * last rounds; if they come in time the first round continues the numbering
 * (restore), otherwise the room opens fresh and the rounds are slipped under
 * the live strip when they arrive (backfill), then pushed to `onBackfill`.
 * Every query asks only for rounds that ended before this process started, so
 * a round played here is never listed twice. engine.start() runs exactly once.
 */
export function resumeRoom(engine, admin, opts = {}) {
  const {
    bootWaitMs = BOOT_WAIT_MS,
    timeoutMs = QUERY_TIMEOUT_MS,
    retryDelaysMs = RETRY_DELAYS_MS,
    onBackfill = () => {},
    logger = console,
  } = opts;
  const before = new Date().toISOString();
  let open = false;
  const openRoom = () => {
    if (open) return;
    open = true;
    clearTimeout(bootTimer);
    engine.start();
  };
  const bootTimer = setTimeout(openRoom, bootWaitMs);

  const use = (rec) => {
    if (!rec) return; // nothing persisted yet: a genuinely new room
    if (!open) {
      if (engine.restore(rec)) logger.log(`[restore] ${rec.history.length} rounds, counter at #${rec.lastRoundId}`);
      return;
    }
    if (engine.backfill(rec.history)) {
      logger.log(`[restore] late: ${rec.history.length} earlier rounds slipped under the live strip`);
      onBackfill(engine.history);
    }
  };

  // Never rejects: a failure (in the query or in applying it) is logged and
  // retried, because an unhandled rejection here would take the server down.
  const ask = (attempt) =>
    loadRoundHistory(admin, { before, timeoutMs })
      .then(use)
      .catch((e) => {
        const delay = retryDelaysMs[attempt - 1];
        logger.error(`[restore] attempt ${attempt} failed: ${e?.message || e}${delay != null ? `, retrying in ${delay / 1000}s` : ', giving up'}`);
        if (delay == null) return;
        const t = setTimeout(() => ask(attempt + 1), delay);
        t.unref?.();
      });

  return ask(1).finally(openRoom);
}

// The last persisted rounds, newest first. `rounds` is written only at crash
// time (after the reveal), so nothing here can leak a live round's outcome.
// `before` (ISO time) keeps only rounds that ended earlier.
export async function loadRoundHistory(admin, { limit = 50, timeoutMs = QUERY_TIMEOUT_MS, before } = {}) {
  let query = admin.from('rounds').select('id, crash_point');
  if (before) query = query.lt('ended_at', before);
  query = query.order('id', { ascending: false }).limit(limit);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  const { data, error } = await Promise.race([query, timeout]).finally(() => clearTimeout(timer));
  if (error) throw new Error(error.message);
  if (!Array.isArray(data) || data.length === 0) return null;
  return {
    history: data.map((r) => ({ roundId: Number(r.id), crashPoint: Number(r.crash_point) })),
    lastRoundId: Number(data[0].id),
  };
}
