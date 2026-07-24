// PillarPayout — single-process server: Next.js (web) + Socket.IO (game) on ONE
// port, ONE URL. Deployed as a single Render web service. In dev it also runs
// Next in dev mode, so `node server.mjs` is the only process you need locally.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import next from 'next';
import { Server as IOServer } from 'socket.io';
import { attachGameServer } from '@pillarpayout/game-server/attach';

const dir = path.dirname(fileURLToPath(import.meta.url));
const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT) || 3000;

const app = next({ dev, dir });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  const server = createServer((req, res) => handle(req, res));
  // Socket.IO shares the same HTTP server; it intercepts /socket.io/* and passes
  // everything else through to Next.
  const io = new IOServer(server, { cors: { origin: true }, path: '/socket.io' });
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
