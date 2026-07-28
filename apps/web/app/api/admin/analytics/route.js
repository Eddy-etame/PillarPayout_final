// Admin analytics endpoint — powers /admin.
//   GET  → full dashboard payload (profitability, series, game status, users, live/blocked).
//   POST → admin actions ({ action, ... }): block_user, unblock_user, game controls, security.
//
// Auth model: when Supabase is configured we REQUIRE a valid admin session
// (Bearer access token → profiles.role === 'admin'). When Supabase is NOT
// configured (foundation dev), we serve a clearly-flagged demo dataset so the
// screen renders — never real-money claims, just synthetic analytics.
//
// Profitability is computed from REAL Supabase data (bets / rounds / payments):
//   revenue  = Σ bets.amount            (turnover / total wagered)
//   payouts  = Σ bets.winnings          (gross returned to players)
//   net      = revenue − payouts        (gross gaming revenue, GGR)
//   margin   = net / revenue × 100
//   houseEdge (actual) = net / revenue × 100      — the transparent, real edge
//   crashRate = rounds(crash_point < 2×) / rounds × 100
//   plus hourly / daily / weekly / monthly time-series.
// Exact scalar sums use PostgREST aggregates; if a project has aggregates
// disabled we fall back to summing a bounded row sample (flagged). Every query
// is guarded so an unexpected schema can never 500 the dashboard.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// % — the CONFIGURED edge of the engine, used only until there is live turnover
// to compute the actual one. This must track apps/game-server/src/config.js
// (HOUSE_EDGE, default 0.10) or the console contradicts the number the site
// publishes to players — it was 4.0 here while the engine and the landing page
// both said 10 %, which is the kind of discrepancy a regulator reads as intent.
const HOUSE_EDGE = Number(process.env.HOUSE_EDGE || 0.1) * 100;

// Time windows.
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

// Bounds — this endpoint never scans unbounded tables.
const SERIES_CAP = 20_000; // rows pulled to draw the trend charts (most-recent-first)
const RECENT_BETS_CAP = 1_000; // last-5-min bets for live presence
const WITHDRAW_CAP = 5_000; // recent successful withdrawals for the method breakdown
const LIVE_USERS_MAX = 30;
const BLOCK_LOG_CAP = 200;

const MONTHS = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Jun', 'Jul', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'];
const DAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

const WITHDRAW_LABELS = {
  mtn_mobile_money: 'MTN MoMo',
  orange_money: 'Orange Money',
  bank_transfer: 'Virement',
  card: 'Carte bancaire',
  wallet: 'Wallet',
};

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

/* ------------------------------------------------------------------ helpers */
function bearer(request) {
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

// Smooth pseudo-random in [0,1) from an integer seed — stable across refreshes
// so the demo charts don't jump wildly, with a gentle live wobble by the hour.
function wave(seed, salt = 0) {
  const x = Math.sin((seed + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function buildSeries(hourSalt) {
  const specs = {
    hourly: { n: 24, base: 46000, label: (i) => `${String((new Date().getHours() - (23 - i) + 24) % 24).padStart(2, '0')}h` },
    daily: { n: 7, base: 880000, label: (i) => DAYS[i % 7] },
    weekly: { n: 8, base: 5600000, label: (i) => `S${i + 1}` },
    monthly: { n: 12, base: 23500000, label: (i) => MONTHS[i % 12] },
  };
  const out = {};
  for (const [tf, s] of Object.entries(specs)) {
    const labels = [];
    const revenue = [];
    const payouts = [];
    const profit = [];
    for (let i = 0; i < s.n; i++) {
      const rev = Math.round(s.base * (0.68 + 0.62 * wave(i, hourSalt + tf.length)));
      // Real crash-game economics: RTP ~93–97%, so the house keeps a thin slice.
      const rtp = 0.93 + 0.04 * wave(i, 7 + tf.length);
      const pay = Math.round(rev * rtp);
      labels.push(s.label(i));
      revenue.push(rev);
      payouts.push(pay);
      profit.push(rev - pay);
    }
    out[tf] = { labels, revenue, payouts, profit };
  }
  return out;
}

function demoPayload() {
  const hourSalt = new Date().getHours();
  const series = buildSeries(hourSalt);
  const sum = (a) => a.reduce((x, y) => x + y, 0);

  const dailyRevenue = sum(series.hourly.revenue);
  const dailyPayouts = sum(series.hourly.payouts);
  const weeklyRevenue = sum(series.daily.revenue);
  const totalRevenue = sum(series.monthly.revenue);
  const totalPayouts = sum(series.monthly.payouts);
  const netProfit = totalRevenue - totalPayouts;

  const topPlayers = Array.from({ length: 8 }, (_, i) => ({
    id: `demo-${i + 1}`,
    username: ['NjombePlays', 'DoualaKing', 'Yaoundé237', 'MamiWater', 'BeninBoss', 'CashMboko', 'FastEddy', 'MoMoQueen'][i],
    balance: Math.round(8000 + 240000 * wave(i, 3)),
    totalBets: Math.round(120 + 3200 * wave(i, 5)),
    totalWinnings: Math.round(60000 + 1800000 * wave(i, 9)),
    lastActive: new Date(Date.now() - Math.round(wave(i, 11) * 3600_000)).toISOString(),
    blocked: false,
  }));

  const liveUsers = Array.from({ length: 6 }, (_, i) => ({
    id: `live-${i + 1}`,
    username: ['NjombePlays', 'DoualaKing', 'CashMboko', 'MoMoQueen', 'Yaoundé237', 'FastEddy'][i],
    balance: Math.round(2000 + 90000 * wave(i, 21)),
    recent_bets: Math.round(1 + 18 * wave(i, 23)),
    last_active: new Date(Date.now() - Math.round(wave(i, 25) * 120_000)).toISOString(),
  }));

  const blockedUsers = [
    {
      id: 'blk-1',
      username: 'BotFarm_02',
      balance: 0,
      blocked_at: new Date(Date.now() - 86_400_000).toISOString(),
      blocked_reason: 'Comportement automatisé détecté',
    },
  ];

  // ---- Business / economy synthetic block (clearly flagged demo) -----------
  const houseFloat = 4_200_000;
  const dailyBudget = Math.round(houseFloat * 0.05); // 5% of float
  const bonusSpentToday = Math.round(dailyBudget * (0.58 + 0.34 * wave(hourSalt, 41)));
  const realLiability = 2_864_500;
  const bonusLiability = 641_200;

  const budgetHistory = Array.from({ length: 7 }, (_, i) => ({
    label: DAYS[i % 7],
    spent: Math.round(dailyBudget * (0.42 + 0.55 * wave(i, 43))),
    budget: dailyBudget,
  }));

  const flowSeries = {
    labels: Array.from({ length: 7 }, (_, i) => DAYS[i % 7]),
    deposits: Array.from({ length: 7 }, (_, i) => Math.round(900_000 + 700_000 * wave(i, 51))),
    withdrawals: Array.from({ length: 7 }, (_, i) => Math.round(560_000 + 520_000 * wave(i, 53))),
  };
  const depositsToday = flowSeries.deposits[flowSeries.deposits.length - 1];
  const withdrawalsToday = flowSeries.withdrawals[flowSeries.withdrawals.length - 1];

  const signupSeries = {
    labels: Array.from({ length: 14 }, (_, i) => `J-${13 - i}`),
    counts: Array.from({ length: 14 }, (_, i) => Math.round(38 + 84 * wave(i, 61))),
  };
  const demoSessions = 638;
  const signupsToday = signupSeries.counts[signupSeries.counts.length - 1];

  const biggestWins = topPlayers.slice(0, 6).map((pl, i) => {
    const mult = round1(2.2 + 44 * wave(i, 71));
    const bet = Math.round(500 + 9500 * wave(i, 73));
    return {
      id: `win-${i + 1}`,
      username: pl.username,
      amount: Math.round(bet * mult),
      multiplier: mult,
      bet,
      at: new Date(Date.now() - Math.round(wave(i, 77) * 6 * 3600_000)).toISOString(),
    };
  }).sort((a, b) => b.amount - a.amount);

  return {
    demo: true,
    generatedAt: new Date().toISOString(),
    houseEdge: HOUSE_EDGE,
    money: {
      houseFloat,
      realLiability,
      bonusLiability,
      totalLiability: realLiability + bonusLiability,
      netPosition: houseFloat - (realLiability + bonusLiability),
    },
    bonusBudget: {
      rate: 5,
      dailyBudget,
      spentToday: bonusSpentToday,
      remaining: Math.max(0, dailyBudget - bonusSpentToday),
      paused: bonusSpentToday >= dailyBudget,
      pct: round1((bonusSpentToday / dailyBudget) * 100),
      history: budgetHistory,
    },
    flows: {
      depositsToday,
      withdrawalsToday,
      netFlow: depositsToday - withdrawalsToday,
      depositCount: 214,
      withdrawalCount: 96,
      series: flowSeries,
    },
    signups: {
      today: signupsToday,
      total: 12_480,
      series: signupSeries,
      conversion: { demoSessions, signups: signupsToday, rate: round1((signupsToday / demoSessions) * 100) },
    },
    abTest: {
      metric: 'Conversion démo → 1er dépôt',
      variants: [
        { variant: 'A', defaultBet: 250, users: 6208, avgFirstBet: 268, conversion: 21.4, ggr: 1_284_000 },
        { variant: 'B', defaultBet: 500, users: 6272, avgFirstBet: 512, conversion: 26.8, ggr: 1_735_500 },
      ],
    },
    edgeByMarket: [
      { code: 'CM', market: 'Cameroun', edge: 4.1, turnover: 168_400_000, ggr: 6_904_400 },
      { code: 'CI', market: "Côte d'Ivoire", edge: 3.8, turnover: 54_200_000, ggr: 2_059_600 },
      { code: 'SN', market: 'Sénégal', edge: 4.4, turnover: 41_800_000, ggr: 1_839_200 },
      { code: 'NG', market: 'Nigeria', edge: 3.6, turnover: 38_600_000, ggr: 1_389_600 },
      { code: 'GH', market: 'Ghana', edge: 4.0, turnover: 22_100_000, ggr: 884_000 },
    ],
    biggestWins,
    profitability: {
      totalRevenue,
      totalPayouts,
      netProfit,
      profitMargin: round1((netProfit / totalRevenue) * 100),
      houseEdge: HOUSE_EDGE,
      actualHouseEdge: round1((netProfit / totalRevenue) * 100),
      configuredHouseEdge: HOUSE_EDGE,
      averageBetAmount: 860,
      totalBets: 184_260,
      crashRate: 52.4,
      hourlyRevenue: series.hourly.revenue[series.hourly.revenue.length - 1],
      dailyRevenue,
      dailyPayouts,
      weeklyRevenue,
      monthlyProjection: dailyRevenue * 30,
    },
    series,
    payoutMethods: {
      'MTN MoMo': Math.round(dailyPayouts * 0.44),
      'Orange Money': Math.round(dailyPayouts * 0.33),
      'Carte bancaire': Math.round(dailyPayouts * 0.12),
      Virement: Math.round(dailyPayouts * 0.07),
      Wallet: Math.round(dailyPayouts * 0.04),
    },
    gameStatus: {
      isPaused: false,
      currentRound: 48213 + hourSalt,
      gameState: 'running',
      crashPoint: 2.41,
      multiplier: 1.87,
      activePlayers: 342,
      totalBets: dailyRevenue,
      houseAdvantage: HOUSE_EDGE,
    },
    users: {
      totalUsers: 12_480,
      activeUsers: 1_284,
      newUsersToday: 96,
      topPlayers,
    },
    security: {
      securityLevel: 'ÉLEVÉ',
      failedLoginAttempts: 12,
      suspiciousActivities: 3,
      blockedIPs: 4,
      activeThreats: 1,
      lastSecurityScan: new Date(Date.now() - 3_600_000).toISOString(),
    },
    liveUsers,
    blockedUsers,
  };
}

// ---- Supabase aggregation primitives (all guarded — never throw) -----------

// Exact Σ(column) over a filtered set using PostgREST aggregates. Returns a
// number, or null if aggregates are unavailable/errored (caller then falls back).
async function aggSum(admin, table, column, applyFilter) {
  try {
    let q = admin.from(table).select(`${column}.sum()`);
    if (applyFilter) q = applyFilter(q);
    const { data, error } = await q;
    if (error) return null;
    if (Array.isArray(data) && data.length) {
      const v = data[0]?.sum;
      return v == null ? 0 : Number(v) || 0;
    }
    return 0;
  } catch {
    return null;
  }
}

// Exact COUNT over a filtered set (always available — plain count, no aggregates).
async function countRows(admin, table, applyFilter) {
  try {
    let q = admin.from(table).select('*', { count: 'exact', head: true });
    if (applyFilter) q = applyFilter(q);
    const { count, error } = await q;
    if (error) return 0;
    return typeof count === 'number' ? count : 0;
  } catch {
    return 0;
  }
}

// Σ(column) over rows already in memory whose created_at is within `sinceMs`.
function sumRowsSince(rows, column, now, sinceMs) {
  const since = now - sinceMs;
  let total = 0;
  for (const r of rows) {
    const t = new Date(r.created_at).getTime();
    if (t >= since) total += Number(r[column]) || 0;
  }
  return total;
}

// Prefer the exact aggregate; fall back to the in-memory sample if disabled.
async function windowSum(admin, column, sinceMs, rows, now) {
  const agg = await aggSum(admin, 'bets', column, (q) => q.gte('created_at', new Date(now - sinceMs).toISOString()));
  if (agg != null) return agg;
  return sumRowsSince(rows, column, now, sinceMs);
}

// Bucket bet rows into aligned time-series (most-recent bucket = now).
function buildRealSeries(rows, now) {
  const nowDate = new Date(now);
  const curHour = nowDate.getHours();
  const curMonDay = (nowDate.getDay() + 6) % 7; // 0 = Monday
  const curMonth = nowDate.getMonth();

  const defs = {
    hourly: { n: 24, ms: HOUR, label: (i, n) => `${String((curHour - (n - 1 - i) + 240) % 24).padStart(2, '0')}h` },
    daily: { n: 7, ms: DAY, label: (i, n) => DAYS[(curMonDay - (n - 1 - i) + 70) % 7] },
    weekly: { n: 8, ms: WEEK, label: (i, n) => `S${i + 1}` },
    monthly: { n: 12, ms: MONTH, label: (i, n) => MONTHS[(curMonth - (n - 1 - i) + 120) % 12] },
  };

  const out = {};
  for (const [tf, d] of Object.entries(defs)) {
    const revenue = new Array(d.n).fill(0);
    const payouts = new Array(d.n).fill(0);
    const labels = Array.from({ length: d.n }, (_, i) => d.label(i, d.n));
    for (const r of rows) {
      const age = now - new Date(r.created_at).getTime();
      if (age < 0) continue;
      const idx = d.n - 1 - Math.floor(age / d.ms);
      if (idx < 0 || idx >= d.n) continue;
      revenue[idx] += Number(r.amount) || 0;
      payouts[idx] += Number(r.winnings) || 0;
    }
    out[tf] = { labels, revenue, payouts, profit: revenue.map((v, i) => v - payouts[i]) };
  }
  return out;
}

// Verify the caller is an admin. Returns { user } or a NextResponse error.
async function requireAdmin(admin, request) {
  const token = bearer(request);
  if (!token) return { error: NextResponse.json({ success: false, error: 'Jeton manquant.' }, { status: 401 }) };
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) {
    return { error: NextResponse.json({ success: false, error: 'Session invalide.' }, { status: 401 }) };
  }
  // Schema truth: profiles.role ∈ ('player','admin'). Do NOT select columns that
  // don't exist (a bad projection makes PostgREST error and would 403 real admins).
  const { data: prof } = await admin.from('profiles').select('role').eq('id', data.user.id).single();
  if (prof?.role !== 'admin') {
    return { error: NextResponse.json({ success: false, error: 'Accès refusé.' }, { status: 403 }) };
  }
  return { user: data.user };
}

/* --------------------------------------------- business / economy (live) */
// Money float, real-vs-bonus liability, the 5%/day bonus budget, deposit/
// withdrawal flows, sign-ups and biggest wins — all from real tables. Metrics
// with no server-side source (A/B attribution, per-market edge, demo→signup)
// are returned as null so the UI shows an honest "not instrumented" state
// rather than a fabricated number.
async function businessLive(admin, now, iso) {
  const DAYS_BACK = 14;

  // ---- Money float + segregated player liability -----------------------
  let houseFloat = null;
  let budgetRate = 0.05;
  try {
    const { data } = await admin.from('bonus_settings').select('house_float,daily_budget_rate').limit(1);
    if (Array.isArray(data) && data[0]) {
      houseFloat = Number(data[0].house_float) || 0;
      budgetRate = Number(data[0].daily_budget_rate) || 0.05;
    }
  } catch {}
  const [realLiability, bonusLiability] = await Promise.all([
    aggSum(admin, 'profiles', 'real_balance'),
    aggSum(admin, 'profiles', 'bonus_balance'),
  ]);
  const rl = realLiability || 0;
  const bl = bonusLiability || 0;
  const money = {
    houseFloat,
    realLiability: Math.round(rl),
    bonusLiability: Math.round(bl),
    totalLiability: Math.round(rl + bl),
    netPosition: houseFloat != null ? Math.round(houseFloat - (rl + bl)) : null,
  };

  // ---- Daily bonus budget (5% of float) + history ----------------------
  const dailyBudget = houseFloat != null ? Math.round(houseFloat * budgetRate) : null;
  let bonusBudget = null;
  try {
    const { data } = await admin
      .from('bonus_budget')
      .select('day,spent,float_snapshot,paused')
      .order('day', { ascending: false })
      .limit(7);
    const rows = Array.isArray(data) ? data : [];
    const today = new Date(now).toISOString().slice(0, 10);
    const todayRow = rows.find((r) => r.day === today);
    const spentToday = Number(todayRow?.spent || 0);
    const history = rows
      .slice()
      .reverse()
      .map((r) => {
        const b = Math.round(Number(r.float_snapshot || houseFloat || 0) * budgetRate);
        return { label: String(r.day).slice(5), spent: Math.round(Number(r.spent) || 0), budget: b };
      });
    bonusBudget = {
      rate: round1(budgetRate * 100),
      dailyBudget,
      spentToday: Math.round(spentToday),
      remaining: dailyBudget != null ? Math.max(0, dailyBudget - spentToday) : null,
      paused: todayRow?.paused === true,
      pct: dailyBudget ? round1((spentToday / dailyBudget) * 100) : 0,
      history,
    };
  } catch {}

  // ---- Deposit / withdrawal flows (successful payments) -----------------
  let flows = null;
  try {
    const { data } = await admin
      .from('payment_transactions')
      .select('amount,direction,status,created_at')
      .eq('status', 'success')
      .gte('created_at', iso(DAYS_BACK * DAY))
      .order('created_at', { ascending: false })
      .limit(20_000);
    const rows = Array.isArray(data) ? data : [];
    const dep = new Array(DAYS_BACK).fill(0);
    const wd = new Array(DAYS_BACK).fill(0);
    let depCount = 0;
    let wdCount = 0;
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const todayMs = dayStart.getTime();
    let depToday = 0;
    let wdToday = 0;
    for (const r of rows) {
      const t = new Date(r.created_at).getTime();
      const idx = DAYS_BACK - 1 - Math.floor((now - t) / DAY);
      const amt = Number(r.amount) || 0;
      const isDep = r.direction === 'deposit';
      if (idx >= 0 && idx < DAYS_BACK) (isDep ? dep : wd)[idx] += amt;
      if (isDep) depCount++;
      else wdCount++;
      if (t >= todayMs) isDep ? (depToday += amt) : (wdToday += amt);
    }
    const labels = Array.from({ length: DAYS_BACK }, (_, i) => `J-${DAYS_BACK - 1 - i}`);
    flows = {
      depositsToday: Math.round(depToday),
      withdrawalsToday: Math.round(wdToday),
      netFlow: Math.round(depToday - wdToday),
      depositCount: depCount,
      withdrawalCount: wdCount,
      series: { labels, deposits: dep.map((v) => Math.round(v)), withdrawals: wd.map((v) => Math.round(v)) },
    };
  } catch {}

  // ---- Sign-ups over time ----------------------------------------------
  let signups = null;
  try {
    const { data } = await admin
      .from('profiles')
      .select('created_at')
      .gte('created_at', iso(DAYS_BACK * DAY))
      .limit(50_000);
    const rows = Array.isArray(data) ? data : [];
    const counts = new Array(DAYS_BACK).fill(0);
    for (const r of rows) {
      const t = new Date(r.created_at).getTime();
      const idx = DAYS_BACK - 1 - Math.floor((now - t) / DAY);
      if (idx >= 0 && idx < DAYS_BACK) counts[idx] += 1;
    }
    const labels = Array.from({ length: DAYS_BACK }, (_, i) => `J-${DAYS_BACK - 1 - i}`);
    signups = {
      today: counts[counts.length - 1],
      series: { labels, counts },
      // demo→signup conversion needs a demo-session log that isn't in the DB yet.
      conversion: null,
    };
  } catch {}

  // ---- Biggest wins -----------------------------------------------------
  let biggestWins = [];
  try {
    const { data } = await admin
      .from('bets')
      .select('id,user_id,amount,winnings,cashout_multiplier,created_at')
      .order('winnings', { ascending: false })
      .limit(6);
    const rows = Array.isArray(data) ? data : [];
    let profById = new Map();
    const ids = rows.map((r) => r.user_id).filter(Boolean);
    if (ids.length) {
      try {
        const { data: profs } = await admin.from('profiles').select('id,username').in('id', ids);
        if (Array.isArray(profs)) profById = new Map(profs.map((p) => [p.id, p]));
      } catch {}
    }
    biggestWins = rows.map((r) => ({
      id: r.id,
      username: profById.get(r.user_id)?.username || 'Joueur',
      amount: Math.round(Number(r.winnings) || 0),
      multiplier: Number(r.cashout_multiplier) || null,
      bet: Math.round(Number(r.amount) || 0),
      at: r.created_at,
    }));
  } catch {}

  return {
    money,
    bonusBudget,
    flows,
    signups,
    // No server-side attribution log yet — honest nulls, not invented numbers.
    abTest: null,
    edgeByMarket: null,
    biggestWins,
  };
}

/* ------------------------------------------------ real Supabase dashboard */
async function livePayload(admin) {
  const now = Date.now();
  const iso = (ms) => new Date(now - ms).toISOString();

  // --- One bounded fetch powers the charts and the scalar fallback. --------
  let betRows = [];
  let seriesTruncated = false;
  try {
    const { data } = await admin
      .from('bets')
      .select('amount,winnings,created_at')
      .gte('created_at', iso(365 * DAY))
      .order('created_at', { ascending: false })
      .limit(SERIES_CAP);
    if (Array.isArray(data)) {
      betRows = data;
      seriesTruncated = data.length >= SERIES_CAP;
    }
  } catch {}

  // --- Exact money scalars (aggregate, with in-memory fallback). -----------
  const [
    rev30, pay30, revDay, payDay, revWeek, revHour,
    betCount30, roundCount30, earlyCrash30,
    totalUsers, activeUsers, newUsersToday,
  ] = await Promise.all([
    windowSum(admin, 'amount', MONTH, betRows, now),
    windowSum(admin, 'winnings', MONTH, betRows, now),
    windowSum(admin, 'amount', DAY, betRows, now),
    windowSum(admin, 'winnings', DAY, betRows, now),
    windowSum(admin, 'amount', WEEK, betRows, now),
    windowSum(admin, 'amount', HOUR, betRows, now),
    countRows(admin, 'bets', (q) => q.gte('created_at', iso(MONTH))),
    countRows(admin, 'rounds', (q) => q.gte('created_at', iso(MONTH))),
    countRows(admin, 'rounds', (q) => q.gte('created_at', iso(MONTH)).lt('crash_point', 2.0)),
    countRows(admin, 'profiles'),
    countRows(admin, 'profiles', (q) => q.gte('updated_at', iso(DAY))),
    countRows(admin, 'profiles', (q) => q.gte('created_at', iso(DAY))),
  ]);

  const netProfit = rev30 - pay30;
  const actualHouseEdge = rev30 > 0 ? round1((netProfit / rev30) * 100) : null;
  const profitMargin = rev30 > 0 ? round1((netProfit / rev30) * 100) : 0;
  const crashRate = roundCount30 > 0 ? round1((earlyCrash30 / roundCount30) * 100) : 0;
  const averageBetAmount = betCount30 > 0 ? Math.round(rev30 / betCount30) : 0;

  // --- Latest round → configured edge + game snapshot. ---------------------
  let lastRound = null;
  try {
    const { data } = await admin
      .from('rounds')
      .select('id,crash_point,house_edge,created_at')
      .order('id', { ascending: false })
      .limit(1);
    if (Array.isArray(data) && data[0]) lastRound = data[0];
  } catch {}
  const configuredHouseEdge = lastRound?.house_edge != null ? round1(Number(lastRound.house_edge) * 100) : HOUSE_EDGE;
  const reportedHouseEdge = actualHouseEdge != null ? actualHouseEdge : configuredHouseEdge;

  // --- Users: top players + block audit reasons. ---------------------------
  let topPlayers = [];
  const blockReasons = {};
  try {
    const { data } = await admin
      .from('profiles')
      .select('id,username,balance,is_blocked')
      .order('balance', { ascending: false })
      .limit(8);
    if (Array.isArray(data)) {
      topPlayers = data.map((p) => ({
        id: p.id,
        username: p.username || 'Joueur',
        balance: Number(p.balance || 0),
        totalBets: 0,
        totalWinnings: 0,
        lastActive: null,
        blocked: p.is_blocked === true,
      }));
    }
  } catch {}
  try {
    const { data } = await admin
      .from('admin_logs')
      .select('action,details,created_at')
      .eq('action', 'block_user')
      .order('created_at', { ascending: false })
      .limit(BLOCK_LOG_CAP);
    if (Array.isArray(data)) {
      for (const l of data) {
        const uid = l?.details?.userId;
        if (uid && !blockReasons[uid]) blockReasons[uid] = { reason: l?.details?.reason || null, at: l.created_at };
      }
    }
  } catch {}

  let blockedUsers = [];
  try {
    const { data } = await admin.from('profiles').select('id,username,balance').eq('is_blocked', true).limit(50);
    if (Array.isArray(data)) {
      blockedUsers = data.map((p) => ({
        id: p.id,
        username: p.username || 'Joueur',
        balance: Number(p.balance || 0),
        blocked_reason: blockReasons[p.id]?.reason || null,
        blocked_at: blockReasons[p.id]?.at || null,
      }));
    }
  } catch {}

  // --- Live presence: distinct bettors in the last 5 minutes. --------------
  let activePlayers = 0;
  let liveUsers = [];
  try {
    const { data } = await admin
      .from('bets')
      .select('user_id,created_at')
      .gte('created_at', iso(5 * 60_000))
      .order('created_at', { ascending: false })
      .limit(RECENT_BETS_CAP);
    if (Array.isArray(data) && data.length) {
      const byUser = new Map();
      for (const b of data) {
        if (!b.user_id) continue;
        const e = byUser.get(b.user_id) || { count: 0, last: b.created_at };
        e.count += 1;
        if (new Date(b.created_at) > new Date(e.last)) e.last = b.created_at;
        byUser.set(b.user_id, e);
      }
      activePlayers = byUser.size;
      const ids = Array.from(byUser.keys()).slice(0, LIVE_USERS_MAX);
      let profById = new Map();
      try {
        const { data: profs } = await admin.from('profiles').select('id,username,balance').in('id', ids);
        if (Array.isArray(profs)) profById = new Map(profs.map((p) => [p.id, p]));
      } catch {}
      liveUsers = ids.map((id) => {
        const e = byUser.get(id);
        const p = profById.get(id);
        return {
          id,
          username: p?.username || 'Joueur',
          balance: Number(p?.balance || 0),
          recent_bets: e.count,
          last_active: e.last,
        };
      });
    }
  } catch {}

  // --- Payout method mix: successful withdrawals in the last 24h. ----------
  const payoutMethods = {};
  try {
    const { data } = await admin
      .from('payment_transactions')
      .select('amount,payment_method')
      .eq('direction', 'withdrawal')
      .eq('status', 'success')
      .gte('created_at', iso(DAY))
      .limit(WITHDRAW_CAP);
    if (Array.isArray(data)) {
      for (const w of data) {
        const label = WITHDRAW_LABELS[w.payment_method] || w.payment_method || 'Autre';
        payoutMethods[label] = (payoutMethods[label] || 0) + (Number(w.amount) || 0);
      }
    }
  } catch {}

  // --- BUSINESS / ECONOMY block (float, bonus budget, flows, signups, wins) --
  const business = await businessLive(admin, now, iso);

  // --- Game snapshot (Supabase-derived; live multiplier lives on the game server). ---
  const roundAge = lastRound?.created_at ? now - new Date(lastRound.created_at).getTime() : Infinity;
  const gameStatus = {
    isPaused: false,
    currentRound: Number(lastRound?.id || 0),
    gameState: roundAge < 30_000 ? 'running' : 'idle',
    crashPoint: Number(lastRound?.crash_point || 0),
    multiplier: 1.0, // realtime multiplier is authoritative on the game server, not in the DB
    activePlayers,
    totalBets: Math.round(revDay),
    houseAdvantage: reportedHouseEdge,
  };

  return {
    demo: false,
    generatedAt: new Date(now).toISOString(),
    seriesTruncated,
    houseEdge: reportedHouseEdge,
    ...business,
    profitability: {
      totalRevenue: Math.round(rev30),
      totalPayouts: Math.round(pay30),
      netProfit: Math.round(netProfit),
      profitMargin,
      houseEdge: reportedHouseEdge,
      actualHouseEdge,
      configuredHouseEdge,
      averageBetAmount,
      totalBets: betCount30,
      crashRate,
      hourlyRevenue: Math.round(revHour),
      dailyRevenue: Math.round(revDay),
      dailyPayouts: Math.round(payDay),
      weeklyRevenue: Math.round(revWeek),
      monthlyProjection: Math.round(revDay * 30),
    },
    series: buildRealSeries(betRows, now),
    payoutMethods,
    gameStatus,
    users: {
      totalUsers,
      activeUsers,
      newUsersToday,
      topPlayers,
    },
    security: null, // security telemetry is served by the realtime game server, not this endpoint
    liveUsers,
    blockedUsers,
  };
}

/* ---------------------------------------------------------------------- GET */
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) {
    // Dev / foundation mode — synthetic, clearly flagged.
    return NextResponse.json({ success: true, data: demoPayload() });
  }
  const gate = await requireAdmin(admin, request);
  if (gate.error) return gate.error;
  try {
    const data = await livePayload(admin);
    return NextResponse.json({ success: true, data });
  } catch (e) {
    return NextResponse.json({ success: false, error: 'Échec du chargement des analyses.' }, { status: 500 });
  }
}

/* --------------------------------------------------------------------- POST */
const GAME_ACTIONS = new Set(['pause_game', 'resume_game', 'emergency_stop', 'set_crash_point', 'security_scan', 'block_ip', 'unblock_ip']);

// Best-effort audit trail; never blocks the moderation action if it fails.
async function logAdminAction(admin, adminId, action, details) {
  try {
    await admin.from('admin_logs').insert({ admin_id: adminId, action, details });
  } catch {}
}

export async function POST(request) {
  let body = {};
  try {
    body = await request.json();
  } catch {}
  const action = body?.action;
  if (!action) return NextResponse.json({ ok: false, error: 'Action manquante.' }, { status: 400 });

  const admin = getSupabaseAdmin();

  // Demo mode: acknowledge so the control surface is testable, clearly flagged.
  if (!admin) {
    return NextResponse.json({ ok: true, demo: true, message: 'Mode démo — action simulée (aucun backend connecté).' });
  }

  const gate = await requireAdmin(admin, request);
  if (gate.error) return gate.error;

  // Real, functional user moderation against Supabase. Schema truth:
  // profiles has a single is_blocked boolean; the reason is kept in admin_logs.
  if (action === 'block_user' || action === 'unblock_user') {
    const userId = body.userId;
    if (!userId) return NextResponse.json({ ok: false, error: 'userId requis.' }, { status: 400 });
    const block = action === 'block_user';
    const reason = String(body.reason || 'Action administrateur').slice(0, 255);
    try {
      const { error } = await admin.from('profiles').update({ is_blocked: block }).eq('id', userId);
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, action, { userId, reason: block ? reason : null });
      return NextResponse.json({ ok: true, message: block ? 'Joueur bloqué.' : 'Joueur débloqué.' });
    } catch (e) {
      return NextResponse.json({ ok: false, error: "La modération des joueurs a échoué." }, { status: 500 });
    }
  }

  // Game / security controls live on the realtime game server. Forward if a
  // backend is configured; otherwise report honestly rather than fake success.
  if (GAME_ACTIONS.has(action)) {
    const backend = process.env.GAME_ADMIN_URL || process.env.ADMIN_BACKEND_URL;
    if (!backend) {
      return NextResponse.json(
        { ok: false, error: 'Contrôle de jeu non connecté à ce déploiement.' },
        { status: 503 }
      );
    }
    try {
      const res = await fetch(`${backend.replace(/\/$/, '')}/admin/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': process.env.GAME_ADMIN_KEY || '' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      return NextResponse.json({ ok: res.ok, ...json }, { status: res.ok ? 200 : res.status });
    } catch (e) {
      return NextResponse.json({ ok: false, error: 'Backend de jeu injoignable.' }, { status: 502 });
    }
  }

  return NextResponse.json({ ok: false, error: 'Action inconnue.' }, { status: 400 });
}
