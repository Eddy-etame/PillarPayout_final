import express from 'express';
import http from 'node:http';
import cors from 'cors';
import { Server } from 'socket.io';
import { config, isOriginAllowed } from './config.js';
import { attachGameServer } from './attach.js';

// Standalone game-server (kept for local dev / separate hosting). The merged
// Next.js custom server (apps/web/server.mjs) uses the SAME attachGameServer(),
// so there is exactly one implementation of the game.
// CORS pinned to the env-driven allowlist (audit #29/#30) — the callback form
// checks each request's Origin against config.corsAllowlist instead of blindly
// reflecting it. Same gate for the express REST surface and the Socket.IO server.
const corsOrigin = (origin, cb) => cb(null, isOriginAllowed(origin));

const app = express();
app.use(cors({ origin: corsOrigin, credentials: true }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigin, credentials: true } });
const game = attachGameServer(io);

app.get('/health', (_req, res) =>
  res.json({
    ok: true,
    phase: game.engine.phase,
    roundId: game.engine.roundId,
    backend: game.usingSupabase ? 'supabase' : 'demo',
    // Disclosed liquidity/exposure caps (public).
    caps: { maxWinMult: config.maxWinMult, maxRoundExposure: config.maxRoundExposure },
  })
);

server.listen(config.port, () => {
  console.log(
    `[game-server] :${config.port} — house edge ${config.houseEdge * 100}% — wallet: ${game.usingSupabase ? 'supabase' : 'demo'}`
  );
});
