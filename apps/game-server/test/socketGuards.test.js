import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allow, escapeHtml, isValidAmount, isValidClientSeed } from '../src/attach.js';
import { config, isOriginAllowed } from '../src/config.js';

// ── Per-event token bucket ───────────────────────────────────────────────────
test('allow() drains a per-key bucket then rejects the overflow', async () => {
  const key = 'user-flood-1';
  const budget = config.rateLimits.balance.points; // default 5
  for (let i = 0; i < budget; i++) {
    assert.equal(await allow('balance', key), true, `emit ${i + 1} within budget`);
  }
  // One past the window budget is rejected cleanly (false, not a throw).
  assert.equal(await allow('balance', key), false, 'over-limit emit is blocked');

  // A different key has its own independent bucket.
  assert.equal(await allow('balance', 'user-flood-2'), true);
});

// ── Payload bounds ───────────────────────────────────────────────────────────
test('isValidAmount accepts finite positives, rejects junk', () => {
  assert.equal(isValidAmount(100), true);
  assert.equal(isValidAmount('250'), true);
  assert.equal(isValidAmount(0), false);
  assert.equal(isValidAmount(-5), false);
  assert.equal(isValidAmount(Number.NaN), false);
  assert.equal(isValidAmount(Infinity), false);
  assert.equal(isValidAmount('abc'), false);
  assert.equal(isValidAmount(undefined), false);
});

test('isValidClientSeed bounds the seed length and allows absence', () => {
  assert.equal(isValidClientSeed(undefined), true, 'optional seed');
  assert.equal(isValidClientSeed('player-entropy'), true);
  assert.equal(isValidClientSeed(''), false, 'empty seed is not genuine entropy');
  assert.equal(isValidClientSeed('x'.repeat(config.clientSeedMaxLen)), true);
  assert.equal(isValidClientSeed('x'.repeat(config.clientSeedMaxLen + 1)), false);
  assert.equal(isValidClientSeed(12345), false, 'must be a string');
});

// ── Chat XSS hardening ───────────────────────────────────────────────────────
test('escapeHtml neutralises markup in chat', () => {
  assert.equal(
    escapeHtml('<img src=x onerror=alert(1)>'),
    '&lt;img src=x onerror=alert(1)&gt;'
  );
  assert.equal(escapeHtml(`a & b "c" 'd'`), 'a &amp; b &quot;c&quot; &#39;d&#39;');
});

// ── CORS allowlist ───────────────────────────────────────────────────────────
test('isOriginAllowed pins to the allowlist, allows non-browser clients', () => {
  const saved = config.corsAllowlist;
  try {
    config.corsAllowlist = ['https://pillarpayout.com'];
    assert.equal(isOriginAllowed('https://pillarpayout.com'), true);
    assert.equal(isOriginAllowed('https://evil.example'), false, 'foreign origin blocked');
    assert.equal(isOriginAllowed(undefined), true, 'no Origin header (native/curl) allowed');

    config.corsAllowlist = []; // local-dev fallback = allow all
    assert.equal(isOriginAllowed('https://anything.example'), true);

    config.corsAllowlist = ['*']; // explicit wildcard = allow all
    assert.equal(isOriginAllowed('https://anything.example'), true);
  } finally {
    config.corsAllowlist = saved;
  }
});

// ── Same-origin survives a stale allowlist (the "salle hors ligne" outage) ────
test('isOriginAllowed always admits the page served by this host', () => {
  const saved = config.corsAllowlist;
  try {
    // A stale dashboard value that no longer names the live host.
    config.corsAllowlist = ['https://pillarpayout.onrender.com'];
    const host = 'pillarpayout-final.onrender.com';
    assert.equal(isOriginAllowed('https://pillarpayout-final.onrender.com', host), true, 'own page connects');
    assert.equal(isOriginAllowed('https://PillarPayout-Final.onrender.com', host), true, 'host compare is case-blind');
    assert.equal(isOriginAllowed('https://evil.example', host), false, 'foreign page still blocked');
    assert.equal(
      isOriginAllowed('https://pillarpayout-final.onrender.com.evil.example', host),
      false,
      'suffix trick blocked'
    );
    assert.equal(isOriginAllowed('http://localhost:3000', 'localhost:3000'), true, 'port is part of the host');
    assert.equal(isOriginAllowed('http://localhost:4000', 'localhost:3000'), false, 'other port blocked');
    assert.equal(isOriginAllowed('not a url', host), false, 'junk origin blocked');
    assert.equal(isOriginAllowed('https://evil.example', undefined), false, 'no Host = no same-origin pass');
  } finally {
    config.corsAllowlist = saved;
  }
});
