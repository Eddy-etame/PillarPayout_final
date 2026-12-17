// Provably-fair audit trail persistence.
//
// Subscribes to the events the RoundEngine already emits and writes the
// permanent record to Supabase: one `rounds` row per round (crash_point +
// seeds + nonce + house_edge — everything a player needs to independently
// verify fairness) plus one `bets` row and one `round_results` row per player
// per round. It NEVER touches the engine's logic and never moves money — money
// is the wallet's job (adjust_balance). This is bookkeeping only.
//
// Timeline per round:
//   betting  -> players place bets            (buffered here, in memory)
//   running  -> crash_point + client_seed set
//   crashed  -> full reveal available         -> flush the whole round to the DB
//
// Bets are buffered until 'crashed' because the `rounds` row can't exist earlier
// (crash_point and client_seed are NOT NULL and unknown during betting), and at
// crash time we have every bet, every outcome, and the full reveal in one place.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function attachPersistence(engine, admin, { houseEdge, onRecorded } = {}) {
  if (!admin) return () => {}; // demo mode: nothing to persist

  const pending = new Map(); // engineRoundId -> { bets: Map, outcomes: Map }

  const bucket = (roundId) => {
    let b = pending.get(roundId);
    if (!b) {
      b = { bets: new Map(), outcomes: new Map() };
      pending.set(roundId, b);
    }
    return b;
  };

  const onBet = ({ userId, amount, roundId }) => {
    if (!UUID_RE.test(String(userId))) return; // skip guests — no profiles row to FK to
    bucket(roundId).bets.set(userId, { userId, amount });
  };

  const onCashout = ({ userId, multiplier, payout, roundId }) => {
    if (!UUID_RE.test(String(userId))) return;
    bucket(roundId).outcomes.set(userId, {
      result: 'win',
      cashout_multiplier: multiplier,
      winnings: payout,
    });
  };

  const onLost = ({ userId, roundId }) => {
    if (!UUID_RE.test(String(userId))) return;
    bucket(roundId).outcomes.set(userId, {
      result: 'loss',
      cashout_multiplier: null,
      winnings: 0,
    });
  };

  const onCrashed = (reveal) => {
    flush(reveal).catch((e) =>
      console.error(`[persist] round ${reveal?.roundId} flush failed: ${e?.message || e}`)
    );
  };

  async function flush(reveal) {
    const { roundId, crashPoint, serverSeed, serverSeedHash, clientSeed, nonce } = reveal;
    const b = pending.get(roundId);
    pending.delete(roundId);

    // 1) The provably-fair round record.
    const { data: round, error: roundErr } = await admin
      .from('rounds')
      .insert({
        crash_point: crashPoint,
        server_seed: serverSeed,
        server_seed_hash: serverSeedHash,
        client_seed: clientSeed,
        nonce,
        house_edge: houseEdge,
        ended_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    if (roundErr) {
      console.error(`[persist] rounds insert failed: ${roundErr.message}`);
      return;
    }
    const dbRoundId = round.id;
    // Tell the room which record this round became, so the number it shows
    // stays the number a player can look up. A failing listener never costs
    // the bets their audit rows.
    try {
      onRecorded?.(roundId, dbRoundId);
    } catch (e) {
      console.error(`[persist] round ${roundId} recorded as #${dbRoundId}, listener failed: ${e?.message || e}`);
    }

    if (!b || b.bets.size === 0) return;

    // 2) Every bet + its settled result for this round.
    const betRows = [];
    const resultRows = [];
    for (const { userId, amount } of b.bets.values()) {
      const o = b.outcomes.get(userId) || {
        result: 'loss',
        cashout_multiplier: null,
        winnings: 0,
      };
      betRows.push({
        user_id: userId,
        round_id: dbRoundId,
        amount,
        cashout_multiplier: o.cashout_multiplier,
        final_multiplier: crashPoint,
        winnings: o.winnings,
        result: o.result,
        status: 'settled',
      });
      resultRows.push({
        user_id: userId,
        round_id: dbRoundId,
        bet_amount: amount,
        cashout_multiplier: o.cashout_multiplier,
        final_multiplier: crashPoint,
        result: o.result,
        winnings: o.winnings,
      });
    }

    const [{ error: betErr }, { error: resErr }] = await Promise.all([
      admin.from('bets').insert(betRows),
      admin.from('round_results').insert(resultRows),
    ]);
    if (betErr) console.error(`[persist] bets insert failed: ${betErr.message}`);
    if (resErr) console.error(`[persist] round_results insert failed: ${resErr.message}`);
  }

  engine.on('bet', onBet);
  engine.on('cashout', onCashout);
  engine.on('bet:lost', onLost);
  engine.on('crashed', onCrashed);

  // Detach (used by tests / graceful shutdown).
  return () => {
    engine.off('bet', onBet);
    engine.off('cashout', onCashout);
    engine.off('bet:lost', onLost);
    engine.off('crashed', onCrashed);
  };
}
