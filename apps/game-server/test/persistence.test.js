import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachPersistence } from '../src/persistence.js';

const REVEAL = { roundId: 1, crashPoint: 2, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1 };
const PLAYER = '11111111-1111-4111-8111-111111111111';

// A database that records which tables were written and numbers rounds from `id`.
function recordingAdmin(id) {
  const written = [];
  return {
    written,
    from: (table) => ({
      insert: () => {
        written.push(table);
        if (table === 'rounds') return { select: () => ({ single: async () => ({ data: { id }, error: null }) }) };
        return Promise.resolve({ error: null });
      },
    }),
  };
}

test('a written round tells the room which record it became', async () => {
  const engine = new EventEmitter();
  const seen = await new Promise((resolve) => {
    attachPersistence(engine, recordingAdmin(2710), {
      houseEdge: 0.1,
      onRecorded: (roundId, recordedId) => resolve([roundId, recordedId]),
    });
    engine.emit('crashed', REVEAL);
  });
  assert.deepEqual(seen, [1, 2710]);
});

test('a failing listener never costs the bets their audit rows', async () => {
  const engine = new EventEmitter();
  const admin = recordingAdmin(2710);
  const quiet = console.error;
  console.error = () => {};
  try {
    attachPersistence(engine, admin, {
      houseEdge: 0.1,
      onRecorded: () => {
        throw new Error('boom');
      },
    });
    engine.emit('bet', { userId: PLAYER, amount: 100, roundId: 1 });
    engine.emit('bet:lost', { userId: PLAYER, roundId: 1 });
    engine.emit('crashed', REVEAL);
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    console.error = quiet;
  }
  assert.deepEqual([...admin.written].sort(), ['bets', 'round_results', 'rounds']);
});
