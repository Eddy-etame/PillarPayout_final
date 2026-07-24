'use client';
// AURUM admin charts — pure inline SVG, zero dependencies (kind to low-end Android).
// Colours are the AURUM tokens; gold = energy/revenue, mint = win/payout semantic,
// crash red = loss. Everything scales via viewBox + width:100%.
import { useId } from 'react';
import { formatFCFA, formatNumber } from '@/lib/format';

const GOLD_HOT = '#ffd25a';
const GOLD = '#ffb020';
const GOLD_DEEP = '#ff7a18';
const MINT = '#25f4c0';
const ACID = '#E8FF66'; // win-only accent (task directive)
const CRASH = '#ff3b30';
const LINE = '#242a3b';
const DIM = '#626983';
const MUTED = '#9ba0b3';

/* ---------------- Revenue vs Payouts area+line trend ---------------- */
export function RevenueChart({ labels = [], revenue = [], payouts = [] }) {
  const uid = useId().replace(/:/g, '');
  const W = 720;
  const H = 280;
  const pl = 56;
  const pr = 16;
  const pt = 18;
  const pb = 30;
  const iw = W - pl - pr;
  const ih = H - pt - pb;
  const n = Math.max(labels.length, revenue.length);
  const max = Math.max(1, ...revenue, ...payouts) * 1.12;

  const x = (i) => pl + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v) => pt + ih - (v / max) * ih;

  const linePath = (arr) => arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const areaPath = revenue.length
    ? `${linePath(revenue)} L${x(revenue.length - 1).toFixed(1)},${(pt + ih).toFixed(1)} L${x(0).toFixed(1)},${(pt + ih).toFixed(1)} Z`
    : '';

  const grid = [0, 0.25, 0.5, 0.75, 1];
  const labelStep = n > 12 ? Math.ceil(n / 8) : 1;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Tendance revenus contre versements" style={{ display: 'block' }}>
      <defs>
        <linearGradient id={`rev-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={GOLD_HOT} stopOpacity="0.42" />
          <stop offset="55%" stopColor={GOLD} stopOpacity="0.14" />
          <stop offset="100%" stopColor={GOLD_DEEP} stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`stroke-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={GOLD_HOT} />
          <stop offset="100%" stopColor={GOLD_DEEP} />
        </linearGradient>
      </defs>

      {grid.map((g, i) => {
        const gy = pt + ih - g * ih;
        return (
          <g key={i}>
            <line x1={pl} y1={gy} x2={W - pr} y2={gy} stroke={LINE} strokeWidth="1" strokeDasharray={i === 0 ? '0' : '3 5'} />
            <text x={pl - 10} y={gy + 3.5} textAnchor="end" fontSize="10" fill={DIM} fontFamily="var(--pp-font-mono)">
              {formatNumber(Math.round((g * max) / 1000))}k
            </text>
          </g>
        );
      })}

      {areaPath && <path d={areaPath} fill={`url(#rev-${uid})`} />}
      {payouts.length > 0 && (
        <path d={linePath(payouts)} fill="none" stroke={MINT} strokeWidth="1.6" strokeOpacity="0.65" strokeDasharray="5 4" strokeLinecap="round" strokeLinejoin="round" />
      )}
      {revenue.length > 0 && (
        <path d={linePath(revenue)} fill="none" stroke={`url(#stroke-${uid})`} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      )}

      {revenue.map((v, i) => (
        <circle key={i} cx={x(i)} cy={y(v)} r="2.6" fill={GOLD_HOT}>
          <title>{`${labels[i] ?? i} · Revenu ${formatFCFA(v)}${payouts[i] != null ? ` · Versé ${formatFCFA(payouts[i])}` : ''}`}</title>
        </circle>
      ))}

      {labels.map((l, i) =>
        i % labelStep === 0 ? (
          <text key={i} x={x(i)} y={H - 10} textAnchor="middle" fontSize="10" fill={MUTED} fontFamily="var(--pp-font-mono)">
            {l}
          </text>
        ) : null
      )}
    </svg>
  );
}

/* ---------------- Net-profit per-bucket bars ---------------- */
export function ProfitBars({ labels = [], profit = [] }) {
  const uid = useId().replace(/:/g, '');
  const W = 720;
  const H = 200;
  const pl = 56;
  const pr = 16;
  const pt = 14;
  const pb = 28;
  const iw = W - pl - pr;
  const ih = H - pt - pb;
  const n = profit.length || 1;
  const max = Math.max(1, ...profit) * 1.1;
  const bw = Math.min(38, (iw / n) * 0.62);
  const step = iw / n;
  const y = (v) => pt + ih - (v / max) * ih;
  const labelStep = n > 12 ? Math.ceil(n / 8) : 1;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Bénéfice net par période" style={{ display: 'block' }}>
      <defs>
        <linearGradient id={`bar-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={GOLD_HOT} />
          <stop offset="100%" stopColor={GOLD_DEEP} />
        </linearGradient>
      </defs>
      <line x1={pl} y1={pt + ih} x2={W - pr} y2={pt + ih} stroke={LINE} strokeWidth="1" />
      {profit.map((v, i) => {
        const cx = pl + step * i + step / 2;
        const h = Math.max(1, (v / max) * ih);
        return (
          <g key={i}>
            <rect x={cx - bw / 2} y={pt + ih - h} width={bw} height={h} rx="3" fill={`url(#bar-${uid})`}>
              <title>{`${labels[i] ?? i} · Bénéfice ${formatFCFA(v)}`}</title>
            </rect>
          </g>
        );
      })}
      {labels.map((l, i) =>
        i % labelStep === 0 ? (
          <text key={i} x={pl + step * i + step / 2} y={H - 9} textAnchor="middle" fontSize="10" fill={MUTED} fontFamily="var(--pp-font-mono)">
            {l}
          </text>
        ) : null
      )}
    </svg>
  );
}

/* ---------------- Payout-method horizontal bars ---------------- */
export function MethodBars({ data = {} }) {
  const entries = Object.entries(data);
  const total = entries.reduce((s, [, v]) => s + Number(v || 0), 0) || 1;
  const max = Math.max(1, ...entries.map(([, v]) => Number(v || 0)));
  return (
    <div className="pp-stack pp-gap-3">
      {entries.map(([k, v]) => {
        const pct = (Number(v) / max) * 100;
        const share = ((Number(v) / total) * 100).toFixed(1);
        return (
          <div key={k} className="pp-stack pp-gap-1">
            <div className="pp-between" style={{ fontSize: 12 }}>
              <span className="pp-muted">{k}</span>
              <span className="pp-mono" style={{ color: 'var(--pp-text)' }}>
                {formatFCFA(v)} · {share}%
              </span>
            </div>
            <div style={{ height: 8, borderRadius: 999, background: 'var(--pp-panel-3)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${pct}%`, borderRadius: 999, background: 'var(--pp-gold-grad-h)' }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- Radial percentage meter ---------------- */
export function MeterRing({ value = 0, label, sub, tone = 'gold', max = 100 }) {
  const uid = useId().replace(/:/g, '');
  const size = 132;
  const stroke = 11;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, value / max));
  const color = tone === 'mint' ? MINT : tone === 'crash' ? '#ff3b30' : GOLD;
  const gA = tone === 'mint' ? '#58ffd8' : tone === 'crash' ? '#ff6a60' : GOLD_HOT;
  const gB = tone === 'mint' ? MINT : tone === 'crash' ? '#ff3b30' : GOLD_DEEP;
  return (
    <div className="pp-center pp-stack pp-gap-2" style={{ textAlign: 'center' }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={`${label} ${value}${max === 100 ? '%' : ''}`}>
        <defs>
          <linearGradient id={`ring-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={gA} />
            <stop offset="100%" stopColor={gB} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={LINE} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`url(#ring-${uid})`}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ filter: `drop-shadow(0 0 6px ${color}66)` }}
        />
        <text x="50%" y="47%" textAnchor="middle" fontSize="26" fontWeight="600" fill={color} fontFamily="var(--pp-font-mono)">
          {value}
          {max === 100 ? '%' : ''}
        </text>
        {sub && (
          <text x="50%" y="63%" textAnchor="middle" fontSize="10" fill={DIM} fontFamily="var(--pp-font-mono)">
            {sub}
          </text>
        )}
      </svg>
      <span className="pp-stat__label">{label}</span>
    </div>
  );
}

/* ---------------- Money-float split: real vs bonus liability ---------------- */
// A single stacked bar showing what the house owes players (real, withdrawable +
// bonus, locked) measured against the house float. Real = gold, bonus = dim gold.
export function FloatSplit({ houseFloat = 0, realLiability = 0, bonusLiability = 0 }) {
  const liability = realLiability + bonusLiability;
  const scale = Math.max(houseFloat || 0, liability, 1);
  const realPct = (realLiability / scale) * 100;
  const bonusPct = (bonusLiability / scale) * 100;
  const floatPct = houseFloat ? (houseFloat / scale) * 100 : 0;
  const coverage = liability > 0 && houseFloat != null ? (houseFloat / liability) * 100 : null;
  return (
    <div className="pp-stack pp-gap-3" style={{ paddingTop: 4 }}>
      <div style={{ position: 'relative', height: 30, borderRadius: 8, background: 'var(--pp-panel-3)', overflow: 'hidden' }}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>
          <div style={{ width: `${realPct}%`, background: 'var(--pp-gold-grad-h)' }} title={`Réel (retirable) ${formatFCFA(realLiability)}`} />
          <div style={{ width: `${bonusPct}%`, background: 'rgba(255,176,32,0.34)' }} title={`Bonus (bloqué) ${formatFCFA(bonusLiability)}`} />
        </div>
        {houseFloat != null && floatPct > 0 && floatPct < 100 && (
          <div style={{ position: 'absolute', top: -2, bottom: -2, left: `${floatPct}%`, width: 2, background: MINT, boxShadow: `0 0 8px ${MINT}` }} title={`Float ${formatFCFA(houseFloat)}`} />
        )}
      </div>
      <div className="pp-row pp-gap-4 pp-wrap" style={{ fontSize: 11, fontFamily: 'var(--pp-font-mono)', color: MUTED }}>
        <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: GOLD, marginRight: 6, verticalAlign: '-1px' }} />Réel {formatFCFA(realLiability)}</span>
        <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'rgba(255,176,32,0.34)', marginRight: 6, verticalAlign: '-1px' }} />Bonus {formatFCFA(bonusLiability)}</span>
        {houseFloat != null && (
          <span><i style={{ display: 'inline-block', width: 10, height: 3, borderRadius: 2, background: MINT, marginRight: 6, verticalAlign: '3px' }} />Float {formatFCFA(houseFloat)}</span>
        )}
      </div>
      {coverage != null && (
        <div style={{ fontSize: 12, fontFamily: 'var(--pp-font-mono)', color: coverage >= 100 ? MINT : GOLD }}>
          Couverture du passif : <b>{Math.round(coverage)}%</b>
        </div>
      )}
    </div>
  );
}

/* ---------------- Bonus daily-budget gauge (5% of float) ---------------- */
// Spent vs the hard 5%/day allowance. Turns crash-red the instant it auto-pauses.
export function BudgetGauge({ spent = 0, budget = 0, paused = false, history = [] }) {
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : 0;
  const danger = paused || pct >= 100;
  const near = pct >= 80;
  const fill = danger ? `linear-gradient(90deg, #ff6b62, ${CRASH})` : 'var(--pp-gold-grad-h)';
  const hMax = Math.max(1, ...history.map((h) => h.budget), ...history.map((h) => h.spent));
  return (
    <div className="pp-stack pp-gap-3" style={{ paddingTop: 4 }}>
      <div style={{ position: 'relative', height: 30, borderRadius: 8, background: 'var(--pp-panel-3)', overflow: 'hidden' }}>
        <div style={{ position: 'absolute', inset: 0, width: `${pct}%`, background: fill, transition: 'width .5s ease' }} />
        <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', fontSize: 12, fontFamily: 'var(--pp-font-mono)', color: pct > 78 ? '#100f0d' : 'var(--pp-text)', fontWeight: 600 }}>
          {Math.round(pct)}%
        </span>
      </div>
      <div className="pp-between" style={{ fontSize: 12, fontFamily: 'var(--pp-font-mono)' }}>
        <span style={{ color: danger ? CRASH : MUTED }}>{paused ? 'BUDGET ÉPUISÉ · EN PAUSE' : `Dépensé ${formatFCFA(spent)}`}</span>
        <span style={{ color: MUTED }}>Plafond {formatFCFA(budget)}</span>
      </div>
      {history.length > 1 && (
        <div className="pp-row pp-gap-2" style={{ alignItems: 'flex-end', height: 46, marginTop: 4 }}>
          {history.map((h, i) => {
            const sh = Math.max(2, (h.spent / hMax) * 42);
            const over = h.spent >= h.budget;
            return (
              <div key={i} className="pp-stack pp-gap-1" style={{ flex: 1, alignItems: 'center' }} title={`${h.label} · ${formatFCFA(h.spent)} / ${formatFCFA(h.budget)}`}>
                <div style={{ width: '70%', maxWidth: 22, height: sh, borderRadius: 3, background: over ? CRASH : 'var(--pp-gold-grad)' }} />
                <span style={{ fontSize: 9, color: DIM, fontFamily: 'var(--pp-font-mono)' }}>{h.label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------- Deposits vs withdrawals grouped bars ---------------- */
export function FlowBars({ labels = [], deposits = [], withdrawals = [] }) {
  const W = 720;
  const H = 220;
  const pl = 56;
  const pr = 16;
  const pt = 14;
  const pb = 28;
  const iw = W - pl - pr;
  const ih = H - pt - pb;
  const n = Math.max(deposits.length, withdrawals.length) || 1;
  const max = Math.max(1, ...deposits, ...withdrawals) * 1.12;
  const step = iw / n;
  const bw = Math.min(15, (step - 6) / 2);
  const labelStep = n > 12 ? Math.ceil(n / 8) : 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Dépôts contre retraits" style={{ display: 'block' }}>
      {[0, 0.5, 1].map((g, i) => {
        const gy = pt + ih - g * ih;
        return (
          <g key={i}>
            <line x1={pl} y1={gy} x2={W - pr} y2={gy} stroke={LINE} strokeWidth="1" strokeDasharray={i === 0 ? '0' : '3 5'} />
            <text x={pl - 10} y={gy + 3.5} textAnchor="end" fontSize="10" fill={DIM} fontFamily="var(--pp-font-mono)">
              {formatNumber(Math.round((g * max) / 1000))}k
            </text>
          </g>
        );
      })}
      {Array.from({ length: n }).map((_, i) => {
        const cx = pl + step * i + step / 2;
        const dh = Math.max(1, ((deposits[i] || 0) / max) * ih);
        const wh = Math.max(1, ((withdrawals[i] || 0) / max) * ih);
        return (
          <g key={i}>
            <rect x={cx - bw - 1} y={pt + ih - dh} width={bw} height={dh} rx="2" fill={GOLD}>
              <title>{`${labels[i] ?? i} · Dépôts ${formatFCFA(deposits[i] || 0)}`}</title>
            </rect>
            <rect x={cx + 1} y={pt + ih - wh} width={bw} height={wh} rx="2" fill={MINT} opacity="0.72">
              <title>{`${labels[i] ?? i} · Retraits ${formatFCFA(withdrawals[i] || 0)}`}</title>
            </rect>
          </g>
        );
      })}
      {labels.map((l, i) =>
        i % labelStep === 0 ? (
          <text key={i} x={pl + step * i + step / 2} y={H - 9} textAnchor="middle" fontSize="9.5" fill={MUTED} fontFamily="var(--pp-font-mono)">
            {l}
          </text>
        ) : null
      )}
    </svg>
  );
}

/* ---------------- Sign-ups area sparkline ---------------- */
export function Sparkline({ labels = [], values = [], color = GOLD }) {
  const uid = useId().replace(/:/g, '');
  const W = 720;
  const H = 150;
  const pl = 40;
  const pr = 14;
  const pt = 12;
  const pb = 24;
  const iw = W - pl - pr;
  const ih = H - pt - pb;
  const n = values.length || 1;
  const max = Math.max(1, ...values) * 1.15;
  const x = (i) => pl + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v) => pt + ih - (v / max) * ih;
  const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = values.length ? `${line} L${x(n - 1).toFixed(1)},${(pt + ih).toFixed(1)} L${x(0).toFixed(1)},${(pt + ih).toFixed(1)} Z` : '';
  const labelStep = n > 10 ? Math.ceil(n / 7) : 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Inscriptions par jour" style={{ display: 'block' }}>
      <defs>
        <linearGradient id={`spk-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.34" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1={pl} y1={pt + ih} x2={W - pr} y2={pt + ih} stroke={LINE} strokeWidth="1" />
      {area && <path d={area} fill={`url(#spk-${uid})`} />}
      {values.length > 0 && <path d={line} fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />}
      {values.map((v, i) => (
        <circle key={i} cx={x(i)} cy={y(v)} r="2.2" fill={color}>
          <title>{`${labels[i] ?? i} · ${formatNumber(v)} inscriptions`}</title>
        </circle>
      ))}
      {labels.map((l, i) =>
        i % labelStep === 0 ? (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="9.5" fill={MUTED} fontFamily="var(--pp-font-mono)">
            {l}
          </text>
        ) : null
      )}
    </svg>
  );
}

/* ---------------- A/B variant comparison ---------------- */
// Two default-bet variants side by side on their headline conversion metric.
export function ABCompare({ variants = [] }) {
  const max = Math.max(1, ...variants.map((v) => Number(v.conversion) || 0));
  const winner = variants.reduce((best, v) => ((Number(v.conversion) || 0) > (Number(best?.conversion) || -1) ? v : best), null);
  return (
    <div className="pp-stack pp-gap-4">
      {variants.map((v) => {
        const isWin = winner && v.variant === winner.variant;
        const pct = (Number(v.conversion) / max) * 100;
        return (
          <div key={v.variant} className="pp-stack pp-gap-2">
            <div className="pp-between" style={{ fontSize: 12, fontFamily: 'var(--pp-font-mono)' }}>
              <span style={{ color: 'var(--pp-text)' }}>
                <b style={{ color: isWin ? ACID : GOLD }}>Variante {v.variant}</b>
                <span style={{ color: MUTED }}> · défaut {formatFCFA(v.defaultBet)}</span>
              </span>
              <span style={{ color: isWin ? ACID : 'var(--pp-text)', fontWeight: 600 }}>
                {v.conversion}% {isWin ? '▲' : ''}
              </span>
            </div>
            <div style={{ height: 12, borderRadius: 999, background: 'var(--pp-panel-3)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${pct}%`, borderRadius: 999, background: isWin ? `linear-gradient(90deg, ${ACID}, #b6e100)` : 'var(--pp-gold-grad-h)' }} />
            </div>
            <div className="pp-row pp-gap-4" style={{ fontSize: 11, color: DIM, fontFamily: 'var(--pp-font-mono)' }}>
              <span>{formatNumber(v.users)} joueurs</span>
              <span>1er pari moy. {formatFCFA(v.avgFirstBet)}</span>
              <span>GGR {formatFCFA(v.ggr)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- House edge per market ---------------- */
export function MarketBars({ rows = [] }) {
  const max = Math.max(1, ...rows.map((r) => Number(r.edge) || 0));
  return (
    <div className="pp-stack pp-gap-3">
      {rows.map((r) => {
        const pct = (Number(r.edge) / max) * 100;
        return (
          <div key={r.code} className="pp-stack pp-gap-1">
            <div className="pp-between" style={{ fontSize: 12 }}>
              <span className="pp-muted">{r.market}</span>
              <span className="pp-mono" style={{ color: 'var(--pp-text)' }}>
                {r.edge}% · {formatFCFA(r.ggr)} GGR
              </span>
            </div>
            <div style={{ height: 8, borderRadius: 999, background: 'var(--pp-panel-3)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${pct}%`, borderRadius: 999, background: 'var(--pp-gold-grad-h)' }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
