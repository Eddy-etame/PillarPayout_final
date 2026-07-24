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

export const config = {
  port: num(process.env.PORT, 4000),
  corsOrigin: process.env.CORS_ORIGIN ?? '*',

  // Supabase (authoritative money + audit trail). When both are set the server
  // uses the SupabaseWallet and requires a valid JWT on connect; otherwise it
  // falls back to the in-memory demo wallet with guest identities.
  supabaseUrl: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',

  houseEdge: num(process.env.HOUSE_EDGE, 0.10),
  maxMultiplier,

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
  maxRoundExposure: num(process.env.MAX_ROUND_EXPOSURE, 50000000),

  minBet: num(process.env.MIN_BET, 100),
  maxBet: num(process.env.MAX_BET, 100000),

  bettingMs: num(process.env.BETTING_MS, 6000),
  crashPauseMs: num(process.env.CRASH_PAUSE_MS, 4000),
  tickMs: num(process.env.TICK_MS, 100),
  growthRate: num(process.env.GROWTH_RATE, 0.198),

  demoStartBalance: num(process.env.DEMO_START_BALANCE, 5000),
};
