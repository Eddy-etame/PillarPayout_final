// Optional dotenv — the server runs fine without it (Render injects env directly).
try {
  await import('dotenv/config');
} catch {
  /* dotenv not installed / not needed */
}

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

// The engine's disclosed maximum crash multiplier. The crash point is already
// capped here (see @pillarpayout/engine), so this doubles as the per-win
// multiplier ceiling. Computed first so MAX_WIN_MULT can default to it.
const maxMultiplier = num(process.env.MAX_MULTIPLIER, 10000);

const list = (v) =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  port: num(process.env.PORT, 4000),
  corsOrigin: process.env.CORS_ORIGIN ?? '*',

  // CORS allowlist (audit #29/#30) — env-driven, comma-separated origins. In
  // production set CORS_ORIGIN to the real web origin(s); the Socket.IO handshake
  // is then pinned to this list instead of reflecting whatever Origin arrives.
  // Empty (local dev) or an explicit '*' falls back to allow-all so the game
  // still runs on one process without a configured domain.
  corsAllowlist: list(process.env.CORS_ORIGIN),

  // Socket.IO per-socket, per-event rate limits (audit #15) — token buckets of
  // `points` actions per `duration` seconds, keyed per user. Tight on the money
  // and chat events, looser on reads. All env-tunable so ops can throttle live.
  rateLimits: {
    bet: { points: num(process.env.RL_BET_POINTS, 10), duration: num(process.env.RL_BET_DURATION, 10) },
    cashout: { points: num(process.env.RL_CASHOUT_POINTS, 15), duration: num(process.env.RL_CASHOUT_DURATION, 10) },
    balance: { points: num(process.env.RL_BALANCE_POINTS, 5), duration: num(process.env.RL_BALANCE_DURATION, 5) },
    chat: { points: num(process.env.RL_CHAT_POINTS, 5), duration: num(process.env.RL_CHAT_DURATION, 10) },
    // Per-IP connection throttle at the handshake.
    connection: { points: num(process.env.RL_CONN_POINTS, 30), duration: num(process.env.RL_CONN_DURATION, 60) },
  },

  // Brief authoritative-balance cache (ms). A `balance` flood collapses to at
  // most one Supabase RPC per user per window instead of one RPC per emit —
  // this is the DB-amplification-DoS guard (audit #15).
  balanceCacheMs: num(process.env.BALANCE_CACHE_MS, 1000),

  // Socket payload bounds.
  clientSeedMaxLen: num(process.env.CLIENT_SEED_MAX_LEN, 128),
  chatMaxLen: num(process.env.CHAT_MAX_LEN, 200),

  // Supabase (authoritative money + audit trail). When both are set the server
  // uses the SupabaseWallet and requires a valid JWT on connect; otherwise it
  // falls back to the in-memory demo wallet with guest identities.
  supabaseUrl: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',

  houseEdge: num(process.env.HOUSE_EDGE, 0.10),
  maxMultiplier,

  // Provable-fairness enforcement: require a genuine per-player client seed on
  // every bet on the real-money book (production, or when the authoritative
  // Supabase wallet is switched on). This is what makes commit-reveal actually
  // grind-proof — see roundEngine `_lockClientSeed`. Off locally so the demo
  // wallet + guest identities still work without a client seed.
  requireClientSeed:
    process.env.REQUIRE_CLIENT_SEED === '1' ||
    process.env.NODE_ENV === 'production' ||
    process.env.GAME_SUPABASE === '1',

  // --- Liquidity / exposure protection (DISCLOSED caps) --------------------
  // These are transparent, published limits — not per-player manipulation —
  // so they never touch provable fairness. The crash point stays the exact
  // value the seeds produce and remains independently verifiable; these caps
  // only bound how much the HOUSE settles.
  //
  // MAX_WIN_MULT — the most a single bet can multiply. Defaults to the engine's
  //   max crash multiplier (the crash point is already clamped there, so by
  //   default this clamp is a no-op and simply makes the disclosed ceiling
  //   explicit and independently configurable — lower it to run a smaller book).
  maxWinMult: num(process.env.MAX_WIN_MULT, maxMultiplier),
  // MAX_ROUND_EXPOSURE — hard ceiling on the AGGREGATE payout the house settles
  //   across ALL players in one round. Stops a single whale (or a coordinated
  //   crowd) from draining the pot on one lucky tower. Tune to your liquidity.
  //
  //   IT IS A PERCENTAGE OF THE BANKROLL, NOT A HAND-TYPED NUMBER.
  //   A fixed figure rots: it is either reckless while the float is small (the
  //   old 50 000 000 default was a 500x promise against a ~100 000 float) or it
  //   silently throttles winnings long after the float has grown. So the ceiling
  //   is derived — HOUSE_FLOAT x EXPOSURE_PCT — and moves the moment the
  //   bankroll does. Raise HOUSE_FLOAT as real money arrives and the cap follows
  //   on its own; nobody has to remember to edit a limit.
  //   MAX_ROUND_EXPOSURE still overrides it outright when set, for the case
  //   where a number must be pinned deliberately.
  //
  //   This value is INTERNAL. It is a risk control, not a marketing claim, and
  //   it is not published on any public page: telling players the house ceiling
  //   advertises the size of the bankroll, which is nobody's business and reads
  //   as weakness. It belongs in the terms, where limits legally live.
  maxRoundExposure: num(
    process.env.MAX_ROUND_EXPOSURE,
    Math.round(num(process.env.HOUSE_FLOAT, 100000) * num(process.env.EXPOSURE_PCT, 0.5))
  ),

  minBet: num(process.env.MIN_BET, 100),
  // MAX_BET — the INVISIBLE risk lever, and the one that protects the dream.
  //
  //   Every operator has stake limits and nobody remarks on them; a published
  //   payout ceiling, by contrast, announces the size of the treasury and caps
  //   what a player lets themselves imagine winning. So exposure is bounded
  //   here, quietly, instead of there, loudly.
  //
  //   Set to 5% of the bankroll — 5 000 FCFA at the current 100 000 float — on
  //   the owner's call, because a 1 000 ceiling feels like a toy and the product
  //   has to look like somewhere real money is played.
  //
  //   Know the arithmetic this buys: the round ceiling (50% of float) is only
  //   10x a maximum stake, so a max-stake player who rides to 10x meets the cap,
  //   and a round reaches 10x roughly 9% of the time. In other words, at this
  //   float, 5 000 stakes WILL produce capped winners. The fix is not a smaller
  //   dream, it is a bigger treasury: for a 5 000 stake to run uncapped to 100x
  //   the house needs ~500 000 of exposure, i.e. a float near 1 000 000 FCFA.
  //   That is the number the raise has to clear before big stakes are safe.
  //   Both limits ride HOUSE_FLOAT, so the day it grows, they grow with it.
  maxBet: num(
    process.env.MAX_BET,
    Math.round(num(process.env.HOUSE_FLOAT, 100000) * num(process.env.MAX_BET_PCT, 0.05))
  ),

  bettingMs: num(process.env.BETTING_MS, 6000),
  crashPauseMs: num(process.env.CRASH_PAUSE_MS, 4000),
  tickMs: num(process.env.TICK_MS, 100),
  growthRate: num(process.env.GROWTH_RATE, 0.198),

  demoStartBalance: num(process.env.DEMO_START_BALANCE, 5000),
};

// CORS gate for the Socket.IO handshake. Returns true only when the request
// origin is permitted. Non-browser clients (native app, curl, health checks)
// send no Origin header and are allowed — CORS only protects browsers. An empty
// allowlist or an explicit '*' entry is the local-dev allow-all fallback.
//
// SAME-ORIGIN IS ALWAYS ALLOWED. `host` is the Host header of the handshake —
// the address the browser actually dialled. A page served by this very server
// (Origin host === Host) is not a cross-site request, so the allowlist has
// nothing to protect there. Without this, one stale CORS_ORIGIN in the Render
// dashboard (a renamed service, a new domain) serves the page and then refuses
// that same page's socket: the whole room reads "hors ligne" while the process
// is healthy. A hostile page on another site still sends its own Origin, which
// never matches our Host, and stays blocked.
export function isOriginAllowed(origin, host) {
  const allow = config.corsAllowlist;
  if (allow.length === 0 || allow.includes('*')) return true;
  if (!origin) return true;
  if (allow.includes(origin)) return true;
  return isSameOrigin(origin, host);
}

export function isSameOrigin(origin, host) {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host.toLowerCase() === String(host).trim().toLowerCase();
  } catch {
    return false;
  }
}
