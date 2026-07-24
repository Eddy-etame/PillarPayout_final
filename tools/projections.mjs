// PillarPayout — revenue + growth model. Run: node tools/projections.mjs
// Two truths held together:
//   (1) Near-term is SMALL (50-100 monthly players). Be honest about it.
//   (2) The lever is HANDLE (total wagered) = players x activity x avg bet,
//       and the growth engine (referral/ambassadors) is what moves players.
// Revenue (GGR) = Handle x house edge.

const FX = 600;          // FCFA per USD (approx, 2026)
const EDGE = 0.10;       // house edge (the dial)
const NET_AFTER_OPS = 0.80;

const fcfa = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(n));
const usd = (n) => '$' + new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(n / FX));
const pad = (s, n) => String(s).padEnd(n);
const padL = (s, n) => String(s).padStart(n);

// Per-active-player monthly behaviour (conservative, crash games have high velocity)
const behaviour = { activeDays: 6, sessionsPerDay: 2, betsPerSession: 10, avgBet: 300 };
const handlePerPlayerMonth = behaviour.activeDays * behaviour.sessionsPerDay * behaviour.betsPerSession * behaviour.avgBet;

function monthly(mau, edge = EDGE) {
  const handle = mau * handlePerPlayerMonth;
  const ggr = handle * edge;
  return { handle, ggr, net: ggr * NET_AFTER_OPS };
}

console.log('\n============== PILLARPAYOUT — REVENUE + GROWTH MODEL ==============');
console.log(`FX ${FX} FCFA/$  |  edge ${EDGE * 100}%  |  per active player ≈ ${fcfa(handlePerPlayerMonth)} FCFA wagered/mo`);
console.log(`(assumes ${behaviour.activeDays} active days x ${behaviour.sessionsPerDay} sessions x ${behaviour.betsPerSession} bets x ${behaviour.avgBet} FCFA)\n`);

console.log('--- REALISTIC LAUNCH (monthly active players = MAU) ---');
console.log(pad('MAU', 8) + padL('Handle/mo', 16) + padL('Revenue/mo', 16) + padL('USD/mo', 12) + padL('Net USD/mo', 12));
console.log('-'.repeat(64));
for (const mau of [50, 100]) {
  const m = monthly(mau);
  console.log(pad(mau, 8) + padL(fcfa(m.handle), 16) + padL(fcfa(m.ggr), 16) + padL(usd(m.ggr), 12) + padL(usd(m.net), 12));
}
console.log('  => Honest: at 50-100 MAU this is a VALIDATION phase (a few hundred $/mo).');
console.log('     The product is proving retention; the referral engine is buying growth.\n');

console.log('--- GROWTH LADDER (same behaviour, more players) ---');
console.log(pad('MAU', 8) + padL('Handle/mo', 18) + padL('Revenue/mo', 18) + padL('USD/mo', 14));
console.log('-'.repeat(58));
for (const mau of [100, 500, 2000, 10000, 50000]) {
  const m = monthly(mau);
  console.log(pad(mau, 8) + padL(fcfa(m.handle), 18) + padL(fcfa(m.ggr), 18) + padL(usd(m.ggr), 14));
}

console.log('\n--- AMBASSADOR MATH (how referral reaches each rung) ---');
const perAmbassador = 20; // active players a decent ambassador brings
for (const target of [100, 500, 2000]) {
  console.log(`  ${padL(target, 5)} MAU  needs ~${Math.ceil(target / perAmbassador)} active ambassadors (@ ${perAmbassador} players each)`);
}

console.log('\n--- EDGE DIAL (at 2,000 MAU) ---');
for (const e of [0.08, 0.10, 0.12]) {
  const m = monthly(2000, e);
  console.log(`  edge ${(e * 100).toFixed(0)}%  ->  ${fcfa(m.ggr)} FCFA/mo (${usd(m.ggr)}/mo)`);
}

console.log('\n--- SEED POT (your ~100,000 FCFA float) ---');
console.log(`  Recovered in expectation after ${fcfa(100000 / EDGE)} FCFA wagered — reached by ~${Math.ceil(100000 / EDGE / handlePerPlayerMonth)} active players in a month.`);
console.log('  It is working capital for variance, not a cost. The edge grows it.\n');
console.log('  NOTE: illustrative; real numbers depend on retention, geo, and marketing.');
console.log('==================================================================\n');
