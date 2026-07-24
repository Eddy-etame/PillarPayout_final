import crypto from 'node:crypto';
import { config } from './config.js';
import { DemoWallet } from './wallet.js';
import { SupabaseWallet } from './supabaseWallet.js';
import { RoundEngine } from './roundEngine.js';
import { getSupabaseAdmin, verifyAccessToken } from './supabase.js';
import { attachPersistence } from './persistence.js';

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
  const useSupabase = !!rawAdmin && (process.env.NODE_ENV === 'production' || process.env.GAME_SUPABASE === '1');
  const admin = useSupabase ? rawAdmin : null;

  const wallet = admin
    ? new SupabaseWallet(admin, {
        onSync: (userId, balance) => io.to(`user:${userId}`).emit('balance:sync', { balance }),
      })
    : new DemoWallet(config.demoStartBalance);

  const engine = new RoundEngine(wallet);
  attachPersistence(engine, admin, { houseEdge: config.houseEdge });

  const room = () => io.to('game');
  engine.on('betting', (d) => room().emit('round:betting', d));
  engine.on('running', (d) => room().emit('round:running', d));
  engine.on('tick', (d) => room().emit('tick', d));
  engine.on('crashed', (d) => room().emit('round:crashed', d));
  engine.on('bet', (d) => room().emit('feed:bet', d));
  engine.on('cashout', (d) => room().emit('feed:cashout', d));

  const broadcastStats = () => room().emit('stats', { players: io.engine.clientsCount });

  // Identify the user from their Supabase JWT (prod) or a guest id (local demo).
  io.use(async (socket, next) => {
    if (admin) {
      const token = socket.handshake.auth?.token;
      const user = await verifyAccessToken(admin, token);
      if (!user) return next(new Error('unauthorized'));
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
      const uid = socket.handshake.auth?.userId || 'guest_' + crypto.randomBytes(4).toString('hex');
      socket.data.userId = uid;
      socket.data.username = socket.handshake.auth?.username || uid;
    }
    next();
  });

  io.on('connection', (socket) => {
    const { userId, username } = socket.data;
    socket.join('game');
    socket.join(`user:${userId}`);
    broadcastStats();

    socket.emit('hello', {
      userId,
      username,
      balance: wallet.get(userId),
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

    socket.on('bet', (payload, cb) => {
      try {
        const r = engine.placeBet(userId, Number(payload?.amount), { username, clientSeed: payload?.clientSeed });
        cb?.({ ok: true, ...r });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('cashout', (_p, cb) => {
      try {
        const r = engine.cashOut(userId);
        cb?.({ ok: true, ...r });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('balance', async (_p, cb) => {
      try {
        if (wallet.load) await wallet.load(userId);
        cb?.({ ok: true, balance: wallet.get(userId) });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('chat', (payload) => {
      const text = String(payload?.text || '').trim().slice(0, 200);
      if (!text) return;
      room().emit('chat', { userId, username, text, ts: Date.now() });
    });
  });

  engine.start();
  return { engine, wallet, usingSupabase: !!admin };
}
