// ============================================================================
// lib/css-guards.test.js — THE STYLESHEETS MUST NOT BREAK ON A PHONE.
//
// Two classes of defect were found across the whole site at once and fixed in
// bulk; these tests keep either from coming back one file at a time.
//
// 1. Unguarded :hover. On a touch screen (≈90% of this market) a tap emulates
//    hover and the state STICKS until the next tap elsewhere — buttons look
//    pressed, chips look selected. Every :hover selector must live inside
//    @media (hover: hover). 78 selectors in 21 files were moved there.
//
// 2. Unreadable text. Labels at 9–10.5px were measured on phones (home strip,
//    /play balance caption, /fairness table). Nothing renders below 11px.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const postcss = require('postcss');
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function cssFiles(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) {
      if (f !== 'node_modules' && f !== '.next') out.push(...cssFiles(p));
    } else if (p.endsWith('.css')) out.push(p);
  }
  return out;
}
const FILES = [...cssFiles(path.join(WEB, 'app')), ...cssFiles(path.join(WEB, 'components'))];
const rel = (f) => path.relative(WEB, f).replace(/\\/g, '/');

test('every :hover selector is guarded by @media (hover: hover)', () => {
  const offenders = [];
  for (const f of FILES) {
    postcss.parse(fs.readFileSync(f, 'utf8')).walkRules((rule) => {
      if (!rule.selector.includes(':hover')) return;
      for (let p = rule.parent; p; p = p.parent) {
        if (p.type === 'atrule' && p.name === 'media' && /hover\s*:\s*hover/.test(p.params)) return;
      }
      offenders.push(`${rel(f)}:${rule.source?.start?.line}  ${rule.selector}`);
    });
  }
  assert.deepEqual(offenders, [], `unguarded :hover (sticks on touch screens):\n${offenders.join('\n')}`);
});

test('no declared font-size below 11px', () => {
  const offenders = [];
  for (const f of FILES) {
    postcss.parse(fs.readFileSync(f, 'utf8')).walkDecls('font-size', (d) => {
      // A plain size, or the FLOOR of a clamp() — clamp(10px, 1.2vw, 12px)
      // renders 10px on every phone.
      const px = /^([\d.]+)px$/.exec(d.value.trim()) || /^clamp\(\s*([\d.]+)px/.exec(d.value.trim());
      if (px && Number(px[1]) < 11) offenders.push(`${rel(f)}:${d.source?.start?.line}  ${d.parent.selector} { font-size: ${d.value} }`);
    });
  }
  assert.deepEqual(offenders, [], `text below 11px (unreadable on a budget phone):\n${offenders.join('\n')}`);
});
