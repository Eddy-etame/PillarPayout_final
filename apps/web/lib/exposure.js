// ============================================================================
// exposure.js — the DISCLOSED liquidity caps, read for public display.
// ----------------------------------------------------------------------------
// Server-only (reads process.env). Import from a server component.
//
// These are the same environment variables the round engine enforces at
// settlement time (apps/game-server/src/config.js → config.maxRoundExposure /
// config.maxWinMult), with the same defaults. The web app and the game server
// run in ONE process on Render (apps/web/server.mjs attaches the Socket.IO game
// to the Next server), so this is not a copy of the cap — it is literally the
// same env var the engine reads. Change MAX_ROUND_EXPOSURE and both move.
//
// Why these are publishable while amounts are not: a cap is a RULE, not a
// position. It says the house's liability per round is BOUNDED — it discloses
// nothing about how much player money is held, how much has been won, or how
// large the float is. See app/api/payouts/route.js for the full exposure rule.
// ============================================================================

// READ THE ENGINE'S OWN CONFIG — do not re-declare the defaults here.
//
// This file used to repeat `num(process.env.MAX_ROUND_EXPOSURE, 50000000)`,
// claiming in a comment that it matched the engine. The moment the engine's
// default was lowered to a survivable 50 000, the two silently disagreed and
// this page kept publishing "aucun tour ne peut payer plus de 50 000 000 FCFA"
// — a 500x promise against a ~100 000 FCFA float, published and quotable.
// A number we PUBLISH must have exactly one source, and it must be the same
// object the settlement path enforces. Now it is: whatever the engine would
// actually pay is what the public page states.
import { config } from '@pillarpayout/game-server/config';

/** Hard ceiling (FCFA) on the AGGREGATE payout the house settles in one round. */
export const MAX_ROUND_EXPOSURE = config.maxRoundExposure;

/** Hard ceiling on the multiplier a single bet can win (defaults to the engine max). */
export const MAX_WIN_MULT = config.maxWinMult;
