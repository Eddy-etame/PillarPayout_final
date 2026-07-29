// PillarPayout — single-process server: Next.js (web) + Socket.IO (game) on ONE
// port, ONE URL. Deployed as a single Render web service. In dev it also runs
// Next in dev mode, so `node server.mjs` is the only process you need locally.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import next from 'next';
import { Server as IOServer } from 'socket.io';
import { attachGameServer } from '@pillarpayout/game-server/attach';
import { runPreflight } from './lib/preflight.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT) || 3000;

const app = next({ dev, dir });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  // REAL-MONEY PREFLIGHT — runs after Next has loaded .env* and before we bind a
  // port, so a half-configured money deploy never accepts a single request. It
  // prints the full READY/NOT-READY table first, then throws with the exact
  // variables to fix. Fail closed, loudly, with instructions.
  runPreflight();

  const server = createServer((req, res) => handle(req, res));
  // Socket.IO shares the same HTTP server; it intercepts /socket.io/* and passes
  // everything else through to Next.
  // CORS: honour the CORS_ORIGIN allowlist here too, not only in attach.js.
  // `true` reflects whatever Origin arrives — fine for a same-origin demo, wrong
  // for a money deploy. Empty/'*' keeps the local allow-all fallback.
  const corsAllow = String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const corsOrigin = corsAllow.length === 0 || corsAllow.includes('*') ? true : corsAllow;
  const io = new IOServer(server, { cors: { origin: corsOrigin }, path: '/socket.io' });
  const game = attachGameServer(io);

  server.listen(port, () => {
    console.log(
      `PillarPayout ▲ web + game on :${port} — ${dev ? 'dev' : 'prod'} — house edge ${config()}% — wallet ${game.usingSupabase ? 'supabase' : 'demo'}`
    );
  });
});

function config() {
  return Number(process.env.HOUSE_EDGE || 0.1) * 100;
}
