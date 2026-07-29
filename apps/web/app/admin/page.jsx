'use client';
// PillarPayout — Admin console (AURUM).
// Gated to role=admin via useAuth/profile (and enforced server-side by the same
// profile role in /api/admin/analytics). Profitability analytics, live players,
// user moderation and game controls — data-dense, premium, mobile-first.
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { formatFCFA, formatNumber, formatMultiplier } from '@/lib/format';
import { Panel, Card, Button, Badge, StatTile, Tabs, Modal, Input, Select, Spinner, useToast } from '@/components/ui';
import { RevenueChart, ProfitBars, MethodBars, MeterRing, FloatSplit, BudgetGauge, FlowBars, Sparkline, ABCompare, MarketBars } from './AdminCharts';
import AdminEvents from './AdminEvents';
import AdminPayouts from './AdminPayouts';
import { CHANNELS, CHANNEL_LABEL } from '@/lib/acquisition';
import s from './admin.module.css';

const TABS = [
  { value: 'business', label: 'Économie' },
  // La caisse sits second, right after the economy: on any given morning the
  // first question is "how are we doing", the second is "who is waiting to be
  // paid". Everything below it is analysis; this one is an obligation.
  { value: 'payouts', label: 'Paiements & KYC' },
  { value: 'acquisition', label: 'Acquisition' },
  { value: 'overview', label: 'Aperçu' },
  { value: 'profitability', label: 'Rentabilité' },
  { value: 'live', label: 'En direct' },
  { value: 'events', label: 'Tournois & Objectifs' },
  { value: 'game', label: 'Contrôle du jeu' },
  { value: 'users', label: 'Utilisateurs' },
  { value: 'security', label: 'Sécurité' },
];

const ACQ_WINDOWS = [7, 14, 30, 90];

const TIMEFRAMES = [
  { value: 'hourly', label: 'Heure' },
  { value: 'daily', label: 'Jour' },
  { value: 'weekly', label: 'Semaine' },
  { value: 'monthly', label: 'Mois' },
];

// The engine's published edge (apps/game-server/src/config.js → HOUSE_EDGE).
// Used as the console's fallback so it can never print "EDGE —%" or "EDGE 0%"
// next to a site that publishes 10 % to every player.
const PUBLISHED_EDGE = 10;

function relTime(iso) {
  if (!iso) return 'jamais';
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return 'date invalide';
  const diff = Math.round((Date.now() - d) / 1000);
  if (diff < 5) return 'à l’instant';
  if (diff < 60) return `il y a ${diff}s`;
  if (diff < 3600) return `il y a ${Math.round(diff / 60)}min`;
  if (diff < 86400) return `il y a ${Math.round(diff / 3600)}h`;
  return `il y a ${Math.round(diff / 86400)}j`;
}

// Compact money for oversized KPI numerals (285 921 040 → "285,9 M"). The exact
// grouped value stays available in the sub-line — this only sizes the headline.
function compact(n) {
  const v = Math.round(Number(n) || 0);
  const a = Math.abs(v);
  const f = (x, d) => (v / x).toFixed(d).replace(/\.0$/, '').replace('.', ',');
  if (a >= 1e9) return `${f(1e9, a >= 1e10 ? 0 : 1)} Md`;
  if (a >= 1e6) return `${f(1e6, a >= 1e7 ? 0 : 1)} M`;
  if (a >= 1e3) return `${f(1e3, a >= 1e4 ? 0 : 1)} k`;
  return String(v);
}

// Today, as AAAA-MM-JJ in the browser's own timezone (the spend form defaults
// to it — a franc spent this morning must not land on yesterday's CPA).
function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// CPA / value cells share one rule: no spend → no CPA (never "0"), and spend
// with zero activated players → ∞, the loudest stop signal on the screen.
function cpaText(row) {
  if (!row) return '—';
  if (row.cpaUndefined) return '∞';
  return row.cpa == null ? '—' : formatFCFA(row.cpa);
}
function roiText(row) {
  if (!row || row.roi == null) return '—';
  return `${row.roi > 0 ? '+' : ''}${row.roi}%`;
}

// One KPI cell in the monumental hairline band. tone: gold | mint | plain.
function Metric({ label, value, unit, sub, tone = 'plain', hero = false, badge }) {
  const vCls = tone === 'gold' ? s.kpiGold : tone === 'mint' ? s.kpiMint : tone === 'acid' ? s.kpiAcid : tone === 'crash' ? s.kpiCrash : '';
  return (
    <div className={`${s.kpiCell} ${hero ? s.kpiHero : ''}`.trim()}>
      <span className={s.kpiLabel}>{label}{badge}</span>
      <span className={`${s.kpiValue} ${vCls}`.trim()}>
        {value}
        {unit ? <em className={s.kpiUnit}>{unit}</em> : null}
      </span>
      {sub ? <span className={s.kpiSub}>{sub}</span> : null}
    </div>
  );
}

export default function AdminPage() {
  const { session, user, profile, loading } = useAuth();
  const toast = useToast();

  const [data, setData] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ok | unauth | forbidden | error
  const [tab, setTab] = useState('business');
  const [timeframe, setTimeframe] = useState('daily');
  const [showSensitive, setShowSensitive] = useState(false);
  const [busy, setBusy] = useState(false);

  // ---- acquisition / CPA ----
  const [acqDays, setAcqDays] = useState(30);
  const [spendChannel, setSpendChannel] = useState(CHANNELS[0].value);
  const [spendCampaign, setSpendCampaign] = useState('');
  const [spendAmount, setSpendAmount] = useState('');
  const [spendDate, setSpendDate] = useState(todayISO);
  const [spendNote, setSpendNote] = useState('');

  const [crashInput, setCrashInput] = useState('');
  const [confirmStop, setConfirmStop] = useState(false);
  const [blockTarget, setBlockTarget] = useState(null);
  const [blockReason, setBlockReason] = useState('');
  const [ipOpen, setIpOpen] = useState(false);
  const [ipVal, setIpVal] = useState('');
  const [ipReason, setIpReason] = useState('');

  const token = session?.access_token || null;

  const fetchData = useCallback(
    async (alive = true) => {
      // No session → this request can ONLY 401. Skip it: the browser logs a
      // failed response to the console itself and no JS can silence that, so
      // firing it would put a permanent red error on /admin for every signed-out
      // visitor. It also stops an anonymous tab polling the endpoint forever.
      if (!token) {
        if (alive) setStatus('unauth');
        return;
      }
      try {
        const res = await fetch(`/api/admin/analytics?acqDays=${acqDays}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: 'no-store',
        });
        if (res.status === 401) {
          if (alive) setStatus('unauth');
          return;
        }
        if (res.status === 403) {
          if (alive) setStatus('forbidden');
          return;
        }
        const json = await res.json();
        if (!res.ok || json.success === false) throw new Error(json.error || 'Échec');
        if (alive) {
          setData(json.data);
          setStatus('ok');
        }
      } catch (e) {
        if (alive) setStatus((prev) => (prev === 'ok' ? 'ok' : 'error'));
      }
    },
    [token, acqDays]
  );

  // Fetch once auth is resolved (so the Bearer token is attached), then poll.
  useEffect(() => {
    if (loading) return;
    if (!token) { setStatus('unauth'); return; } // nothing to poll for
    let alive = true;
    fetchData(alive);
    const id = setInterval(() => fetchData(alive), 20000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [loading, token, fetchData]);

  const runAction = useCallback(
    async (action, payload = {}, okMsg) => {
      setBusy(true);
      try {
        const res = await fetch('/api/admin/analytics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ action, ...payload }),
        });
        const json = await res.json().catch(() => ({}));
        if (json.ok) {
          toast.success(json.message || okMsg || 'Action effectuée.');
          fetchData(true);
          return true;
        }
        toast.error(json.error || "L'action a échoué.");
        return false;
      } catch (e) {
        toast.error('Erreur réseau.');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [token, toast, fetchData]
  );

  /* ---------------------------------------------------------------- gates */
  if (loading || status === 'loading') {
    return (
      <div className={s.gate}>
        <div className="pp-center pp-stack pp-gap-3">
          <Spinner size="lg" />
          <span className="pp-muted">Vérification de l’accès…</span>
        </div>
      </div>
    );
  }
  if (status === 'unauth') {
    return (
      <div className="pp-container">
        <div className={s.gate}>
          <div className={s.gateCard}>
            <span className={s.gateEyebrow}>Console · Accès réservé</span>
            <h1 className={s.gateTitle}>La salle des<br /><em>machines.</em></h1>
            <p className={s.gateSub}>
              Cette console pilote l’économie du jeu — profits, joueurs en direct, modération. Réservée aux administrateurs. Connectez-vous avec un compte autorisé.
            </p>
            <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--lg">Se connecter</Link>
          </div>
        </div>
      </div>
    );
  }
  if (status === 'forbidden') {
    return (
      <div className="pp-container">
        <div className={s.gate}>
          <div className={s.gateCard}>
            <span className={s.gateEyebrow}>Console · 403</span>
            <h1 className={s.gateTitle}>Accès<br /><em>refusé.</em></h1>
            <p className={s.gateSub}>
              Votre compte n’a pas les privilèges administrateur requis pour accéder à cette page.
            </p>
            <Link href="/play" className="pp-btn pp-btn--ghost pp-btn--lg">Retour au jeu</Link>
          </div>
        </div>
      </div>
    );
  }
  if (status === 'error' && !data) {
    return (
      <div className="pp-container">
        <div className={s.gate}>
          <div className={s.gateCard}>
            <span className={s.gateEyebrow}>Console · Erreur</span>
            <h1 className={s.gateTitle}>Chargement<br /><em>impossible.</em></h1>
            <p className={s.gateSub}>Les analyses n’ont pas pu être récupérées.</p>
            <Button variant="gold" onClick={() => fetchData(true)}>Réessayer</Button>
          </div>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const p = data.profitability || {};
  const g = data.gameStatus || {};
  const u = data.users || {};
  const sec = data.security;
  const series = (data.series && data.series[timeframe]) || { labels: [], revenue: [], payouts: [], profit: [] };
  const seriesRevenue = series.revenue.reduce((a, b) => a + b, 0);
  const seriesPayouts = series.payouts.reduce((a, b) => a + b, 0);
  const seriesProfit = seriesRevenue - seriesPayouts;

  const displayName = profile?.username || user?.email?.split('@')[0] || 'admin';
  const gameOn = g.gameState === 'running' && !g.isPaused;

  // ---- business / economy slices ----
  const money = data.money || {};
  const bud = data.bonusBudget;
  const fl = data.flows;
  const su = data.signups;
  const ab = data.abTest;
  const mk = data.edgeByMarket;
  const wins = data.biggestWins || [];

  // ---- acquisition slice ----
  const acq = data.acquisition || null;
  const acqT = acq?.totals || null;
  const fg = acq?.floatGuard || null;

  return (
    <div className={s.page}>
      {/* ---- masthead ---- */}
      <div className={s.masthead}>
        <div>
          <span className={s.eyebrow}><i />Régie · Temps réel</span>
          <h1 className={s.titleXl}>Console <b>Admin</b></h1>
          <p className={s.subtitle}>
            Bonjour {displayName} — supervision complète de la plateforme, du moteur de jeu à la trésorerie.
          </p>
        </div>
        <div className={s.mastheadMeta}>
          <div className={s.metaBadges}>
            {data.demo && (
              <Badge tone="gold" dot title="Données synthétiques — Supabase non configuré">DÉMO</Badge>
            )}
            <Badge tone={gameOn ? 'mint' : 'crash'} dot>
              {g.isPaused ? 'EN PAUSE' : gameOn ? 'JEU ACTIF' : 'ARRÊTÉ'}
            </Badge>
            {/* The PUBLISHED edge — the constant we advertise and the engine runs
                on. This used to print `p.houseEdge`, which is the REALIZED margin
                over the window: with 13 settled bets that all lost it read
                "EDGE 100%", i.e. the console told its owner his house edge was
                100%. Realized margin is a result and belongs beside the revenue
                metric; the dial we publish is a constant and belongs here. */}
            <Badge tone="gold">EDGE {data.houseEdge ?? PUBLISHED_EDGE}%</Badge>
            <Button variant="ghost" size="sm" onClick={() => fetchData(true)}>Actualiser</Button>
          </div>
          <span className={s.metaStamp}>
            Mis à jour{' '}
            <b>{new Date(data.generatedAt || Date.now()).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</b>
          </span>
        </div>
      </div>

      {/* ---- tabs ---- */}
      <div className={s.tabsWrap}>
        <Tabs items={TABS} value={tab} onChange={setTab} ariaLabel="Sections admin" />
      </div>

      {/* ================= BUSINESS / ÉCONOMIE ================= */}
      {tab === 'business' && (
        <div className="pp-stack pp-gap-6">
          {/* headline economy band */}
          <div className={`${s.kpiBand} ${s.kpiBand4}`}>
            <Metric hero tone="gold" label="Float maison" value={money.houseFloat != null ? compact(money.houseFloat) : '—'} unit={money.houseFloat != null ? 'FCFA' : ''} sub={money.houseFloat != null ? formatFCFA(money.houseFloat) : 'bonus_settings non lu'} />
            <Metric tone="mint" label="Revenu · 30j (GGR)" value={compact(p.netProfit)} unit="FCFA" sub={`Marge ${p.profitMargin ?? 0}% · réalisé ${p.houseEdge ?? 0}% (publié ${data.houseEdge ?? PUBLISHED_EDGE}%)`} />
            <Metric label="Passif joueurs" value={compact(money.totalLiability)} unit="FCFA" sub={`Réel ${compact(money.realLiability)} + bonus ${compact(money.bonusLiability)}`} />
            <Metric tone={money.netPosition >= 0 ? 'acid' : 'crash'} label="Position nette" value={money.netPosition != null ? compact(money.netPosition) : '—'} unit={money.netPosition != null ? 'FCFA' : ''} sub="Float − passif" />
          </div>

          {/* money float + bonus budget */}
          <div className={s.grid2}>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>Trésorerie · float vs passif <small>réel vs bonus</small></div>
              <FloatSplit houseFloat={money.houseFloat} realLiability={money.realLiability || 0} bonusLiability={money.bonusLiability || 0} />
              <p className="pp-dim" style={{ fontSize: 12, marginTop: 14, lineHeight: 1.5 }}>
                Le passif <b style={{ color: 'var(--pp-gold)' }}>réel</b> est retirable ; le <b>bonus</b> est bloqué jusqu’à 3× de mise. Le repère indique le float disponible.
              </p>
            </div>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>
                Budget bonus du jour <small>{bud ? `${bud.rate}% du float` : '5% du float'}</small>
                {bud?.paused && <Badge tone="crash" dot>PAUSE</Badge>}
              </div>
              {bud ? (
                <>
                  <BudgetGauge spent={bud.spentToday} budget={bud.dailyBudget || 0} paused={bud.paused} history={bud.history || []} />
                  <div className="pp-between" style={{ marginTop: 14, fontSize: 12 }}>
                    <span className="pp-muted pp-mono">Restant</span>
                    <span className="pp-mono" style={{ color: 'var(--pp-win)' }}>{bud.remaining != null ? formatFCFA(bud.remaining) : '—'}</span>
                  </div>
                </>
              ) : (
                <div className={s.empty}>Budget bonus indisponible (table bonus_budget non lue).</div>
              )}
            </div>
          </div>

          {/* deposits / withdrawals */}
          <div className={s.chartCard}>
            <div className={s.chartHead}>
              <div className={s.chartLead}>
                <span className={s.kpiLabel}>Dépôts vs retraits · 14 jours</span>
                <span className={s.chartLeadNum}>
                  {fl ? compact(fl.netFlow) : '—'}<em>FCFA net</em>
                </span>
              </div>
              <div className={s.legend}>
                <span><i className={s.legendDot} style={{ background: 'var(--pp-gold)' }} />Dépôts {fl ? formatFCFA(fl.depositsToday) : ''}</span>
                <span><i className={s.legendDot} style={{ background: 'var(--pp-win)' }} />Retraits {fl ? formatFCFA(fl.withdrawalsToday) : ''}</span>
              </div>
            </div>
            {fl ? (
              <FlowBars labels={fl.series?.labels || []} deposits={fl.series?.deposits || []} withdrawals={fl.series?.withdrawals || []} />
            ) : (
              <div className={s.empty}>Aucun mouvement de paiement (payment_transactions).</div>
            )}
          </div>

          {/* signups + demo->signup */}
          <div className={s.grid2}>
            <div className={s.chartCard}>
              <div className={s.chartHead}>
                <div className={s.chartLead}>
                  <span className={s.kpiLabel}>Inscriptions · 14 jours</span>
                  <span className={s.chartLeadNum}>{su ? formatNumber(su.today) : '—'}<em>aujourd’hui</em></span>
                </div>
              </div>
              {su ? (
                <Sparkline labels={su.series?.labels || []} values={su.series?.counts || []} />
              ) : (
                <div className={s.empty}>Données d’inscription indisponibles.</div>
              )}
            </div>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>Conversion démo → inscription</div>
              {su?.conversion ? (
                <div className="pp-stack pp-gap-4" style={{ paddingTop: 8 }}>
                  <div className={s.funnelRow}>
                    <span className={s.funnelLbl}>Sessions démo</span>
                    <span className={s.funnelBar}><i style={{ width: '100%' }} /></span>
                    <b className="pp-mono">{formatNumber(su.conversion.demoSessions)}</b>
                  </div>
                  <div className={s.funnelRow}>
                    <span className={s.funnelLbl}>Inscriptions</span>
                    <span className={s.funnelBar}><i style={{ width: `${Math.min(100, su.conversion.rate)}%`, background: 'var(--pp-win-grad)' }} /></span>
                    <b className="pp-mono" style={{ color: 'var(--pp-win)' }}>{formatNumber(su.conversion.signups)}</b>
                  </div>
                  <div className={s.funnelStat}>Taux de conversion <b>{su.conversion.rate}%</b></div>
                </div>
              ) : (
                <div className={s.lockedNote}>
                  <span className={s.kpiLabel}>Non instrumenté</span>
                  <p>Le suivi démo → inscription nécessite un journal de sessions démo côté serveur. Les événements A/B partent actuellement vers GTM/GA côté client.</p>
                </div>
              )}
            </div>
          </div>

          {/* A/B default-bet + edge per market */}
          <div className={s.grid2}>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>
                A/B · pari par défaut <small>{ab?.metric || 'conversion'}</small>
              </div>
              {ab?.variants?.length ? (
                <ABCompare variants={ab.variants} />
              ) : (
                <div className={s.lockedNote}>
                  <span className={s.kpiLabel}>Non instrumenté</span>
                  <p>La variante (A/B) est tirée par appareil dans <code>lib/locale</code> et émise vers l’analytique client. L’attribution serveur (colonne <code>ab_variant</code>) n’est pas encore en base.</p>
                </div>
              )}
            </div>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>Marge maison par marché <small>edge réel</small></div>
              {mk?.length ? (
                <MarketBars rows={mk} />
              ) : (
                <div className={s.lockedNote}>
                  <span className={s.kpiLabel}>Non instrumenté</span>
                  <p>La ventilation par marché nécessite un pays sur les paris/profils. L’edge global est de <b style={{ color: 'var(--pp-gold)' }}>{p.houseEdge ?? data.houseEdge ?? 0}%</b>.</p>
                </div>
              )}
            </div>
          </div>

          {/* biggest wins */}
          <Panel pad={false}>
            <div className="pp-between" style={{ padding: 'var(--pp-s4)', paddingBottom: 'var(--pp-s3)' }}>
              <div className={s.sectionTitle} style={{ marginBottom: 0 }}>
                Plus gros gains <small>{wins.length}</small>
              </div>
            </div>
            {wins.length > 0 ? (
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead>
                    <tr><th>Joueur</th><th>Gain</th><th>Multiplicateur</th><th>Mise</th><th>Quand</th></tr>
                  </thead>
                  <tbody>
                    {wins.map((w, i) => (
                      <tr key={w.id}>
                        <td><span className={s.playerCell}><span className={s.rank}>{String(i + 1).padStart(2, '0')}</span>{w.username}</span></td>
                        <td className={`${s.num} ${s.acid}`}>{formatFCFA(w.amount)}</td>
                        <td className={s.num}>{w.multiplier ? formatMultiplier(w.multiplier) : '—'}</td>
                        <td className="pp-muted">{formatFCFA(w.bet)}</td>
                        <td className="pp-muted">{relTime(w.at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={s.empty}>Aucun gain enregistré pour l’instant.</div>
            )}
          </Panel>
        </div>
      )}

      {/* ================= ACQUISITION / CPA ================= */}
      {tab === 'acquisition' && (
        <div className="pp-stack pp-gap-6">
          <div className={s.sectionHead}>
            <div>
              <span className={s.eyebrow}><i />Distribution</span>
              <h2 className={s.h2}>
                Coût d’acquisition <small>{acqDays} derniers jours</small>
              </h2>
            </div>
            <div className={s.toolbar}>
              {ACQ_WINDOWS.map((d) => (
                <button key={d} className={`${s.tinyBtn} ${acqDays === d ? s.on : ''}`} onClick={() => setAcqDays(d)}>
                  {d} j
                </button>
              ))}
            </div>
          </div>

          {!acq ? (
            <Panel>
              <div className={s.lockedNote}>
                <span className={s.kpiLabel}>Acquisition indisponible</span>
                <p>
                  Le bloc acquisition est calculé côté serveur à partir de Supabase. Il n’est pas disponible en mode
                  démo — aucun chiffre n’est inventé ici.
                </p>
              </div>
            </Panel>
          ) : (
            <>
              {/* ---- the two numbers that decide everything ---- */}
              <div className={`${s.kpiBand} ${s.kpiBand4}`}>
                <Metric
                  hero
                  tone={acqT?.overValue ? 'crash' : 'gold'}
                  label="CPA global"
                  value={cpaText(acqT)}
                  sub={
                    acqT?.spend
                      ? `${formatFCFA(acqT.spend)} dépensés ÷ ${formatNumber(acqT.activated)} activés`
                      : 'Aucune dépense enregistrée — CPA non calculable'
                  }
                  badge={acqT?.overValue ? <Badge tone="crash" dot>ALERTE</Badge> : null}
                />
                <Metric
                  tone="mint"
                  label="Valeur par joueur"
                  value={acqT ? formatFCFA(acqT.valuePerPlayer) : '—'}
                  sub="(GGR − bonus) ÷ joueurs activés"
                />
                <Metric
                  label="Joueurs activés"
                  value={acqT ? `${formatNumber(acqT.activated)} / ${formatNumber(acqT.signups)}` : '—'}
                  sub={acqT ? `Taux d’activation ${acqT.activationRate}% · ≥ 1 mise réelle` : '—'}
                />
                <Metric
                  tone={acqT?.roi == null ? 'plain' : acqT.roi >= 0 ? 'acid' : 'crash'}
                  label="ROI"
                  value={roiText(acqT)}
                  sub={acqT?.spend ? `Net ${formatFCFA(acqT.net)} ÷ dépense` : 'Sans dépense, pas de ROI'}
                />
              </div>

              {/* ---- FLOAT guardrail ---- */}
              <div className={s.grid2}>
                <div className={s.chartCard}>
                  <div className={s.sectionTitle}>
                    Garde-fou float · brûlage du jour <small>{fg?.bonusRate ?? 5}% du float / jour</small>
                    {fg?.overBudget && <Badge tone="crash" dot>DÉPASSÉ</Badge>}
                    {fg?.bonusPaused && <Badge tone="crash" dot>BONUS EN PAUSE</Badge>}
                  </div>
                  {fg ? (
                    <>
                      {/* paused reflects the BONUS engine's own auto-pause only —
                          the gauge already turns crash-red on its own when the
                          combined burn passes the ceiling. */}
                      <BudgetGauge spent={fg.burnToday} budget={fg.dailyBurnBudget || 0} paused={fg.bonusPaused} history={[]} />
                      <div className="pp-stack pp-gap-2" style={{ marginTop: 14, fontSize: 12 }}>
                        <div className="pp-between">
                          <span className="pp-muted pp-mono">Bonus versé aujourd’hui</span>
                          <span className="pp-mono">{formatFCFA(fg.bonusSpentToday)}</span>
                        </div>
                        <div className="pp-between">
                          <span className="pp-muted pp-mono">Dépense campagnes aujourd’hui</span>
                          <span className="pp-mono">{formatFCFA(fg.campaignSpendToday)}</span>
                        </div>
                        <div className="pp-between">
                          <span className="pp-muted pp-mono">Total brûlé / float</span>
                          <span className="pp-mono" style={{ color: fg.overBudget ? 'var(--pp-crash)' : 'var(--pp-gold)' }}>
                            {formatFCFA(fg.burnToday)}
                            {fg.burnPctOfFloat != null ? ` · ${fg.burnPctOfFloat}%` : ''}
                          </span>
                        </div>
                      </div>
                      <p className="pp-dim" style={{ fontSize: 12, marginTop: 12, lineHeight: 1.5 }}>
                        Float maison <b style={{ color: 'var(--pp-gold)' }}>{fg.houseFloat != null ? formatFCFA(fg.houseFloat) : '—'}</b>.
                        Au-delà de {fg.dailyBurnBudget != null ? formatFCFA(fg.dailyBurnBudget) : '—'} par jour (bonus + publicité),
                        le float ne tient plus 20 jours.
                      </p>
                    </>
                  ) : (
                    <div className={s.empty}>Garde-fou indisponible.</div>
                  )}
                </div>

                <div className={s.chartCard}>
                  <div className={s.sectionTitle}>Sortie d’argent · {acqDays} jours</div>
                  <div className={s.ledger} style={{ marginTop: 4 }}>
                    <div className={s.ledgerRow}>
                      <span>Dépense campagnes</span>
                      <b className={s.gold}>{formatFCFA(fg?.campaignSpendWindow || 0)}</b>
                    </div>
                    <div className={s.ledgerRow}>
                      <span>Récompenses parrainage payées</span>
                      <b className={s.gold}>{formatFCFA(fg?.rewardsPaidWindow || 0)}</b>
                    </div>
                    <div className={s.ledgerRow}>
                      <span>Coût bonus (cohorte)</span>
                      <b>{formatFCFA(acqT?.bonusCost || 0)}</b>
                    </div>
                    <div className={s.ledgerRow}>
                      <span>Total misé (cohorte)</span>
                      <b>{formatFCFA(acqT?.wagered || 0)}</b>
                    </div>
                    <div className={s.ledgerRow}>
                      <span>GGR généré (cohorte)</span>
                      <b className={s.mint}>{formatFCFA(acqT?.ggr || 0)}</b>
                    </div>
                    <div className={s.ledgerRow}>
                      <span>Net après acquisition</span>
                      <b className={acqT && acqT.net >= 0 ? s.acid : s.crash}>{formatFCFA(acqT?.net || 0)}</b>
                    </div>
                  </div>
                  <p className="pp-dim" style={{ fontSize: 12, marginTop: 12, lineHeight: 1.5 }}>
                    Cohorte = les comptes créés sur la fenêtre. Leur mise, leur GGR et leur bonus sont comptés à ce jour.
                  </p>
                </div>
              </div>

              {/* ---- per campaign / source ---- */}
              <Panel pad={false}>
                <div className="pp-between" style={{ padding: 'var(--pp-s4)', paddingBottom: 'var(--pp-s3)' }}>
                  <div className={s.sectionTitle} style={{ marginBottom: 0 }}>
                    Par campagne <small>{acq.campaigns?.length || 0}</small>
                  </div>
                  {acq.campaigns?.some((c) => c.overValue) && <Badge tone="crash" dot>CPA &gt; VALEUR</Badge>}
                </div>
                {!acq.attributionReady ? (
                  <div className={s.lockedNote} style={{ margin: 'var(--pp-s4)' }}>
                    <span className={s.kpiLabel}>Attribution non installée</span>
                    <p>
                      Les colonnes <code>profiles.acq_source / acq_campaign</code> n’existent pas encore. Appliquez{' '}
                      <code>supabase/migrations/0007_acquisition.sql</code> : les liens <code>?utm_source=…&amp;utm_campaign=…</code>{' '}
                      seront alors attribués au premier contact, côté serveur. Aucune ligne n’est inventée en attendant.
                    </p>
                  </div>
                ) : acq.campaigns?.length ? (
                  <div className={s.tableWrap}>
                    <table className={s.table}>
                      {/* Column order is the decision itself: what I spent → who
                          it activated → what each cost → what each is worth →
                          ROI. The verdict columns sit first so they survive the
                          horizontal scroll on a phone. */}
                      <thead>
                        <tr>
                          <th>Canal / campagne</th>
                          <th>Dépense</th>
                          <th>Activés</th>
                          <th>CPA</th>
                          <th>Valeur/joueur</th>
                          <th>ROI</th>
                          <th>Inscr.</th>
                          <th>Taux</th>
                          <th>Misé</th>
                          <th>GGR</th>
                          <th>Bonus</th>
                        </tr>
                      </thead>
                      <tbody>
                        {acq.campaigns.map((c) => (
                          <tr key={c.key}>
                            <td>
                              <span className={s.playerCell}>
                                <b>{CHANNEL_LABEL[c.channel] || c.channel || '—'}</b>
                                <span className="pp-muted"> / {c.campaign}</span>
                                {c.overValue && <Badge tone="crash" dot>STOP</Badge>}
                              </span>
                            </td>
                            <td className={`${s.num} ${s.gold}`}>{formatFCFA(c.spend)}</td>
                            <td className={`${s.num} ${s.mint}`}>{formatNumber(c.activated)}</td>
                            <td className={`${s.num} ${c.overValue ? s.crash : ''}`}>{cpaText(c)}</td>
                            <td className={s.num}>{formatFCFA(c.valuePerPlayer)}</td>
                            <td className={`${s.num} ${c.roi == null ? '' : c.roi >= 0 ? s.acid : s.crash}`}>{roiText(c)}</td>
                            <td className={s.num}>{formatNumber(c.signups)}</td>
                            <td className={s.num}>{c.activationRate}%</td>
                            <td className={s.num}>{formatFCFA(c.wagered)}</td>
                            <td className={`${s.num} ${s.mint}`}>{formatFCFA(c.ggr)}</td>
                            <td className={s.num}>{formatFCFA(c.bonusCost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className={s.empty}>
                    Aucune inscription attribuée ni dépense enregistrée sur la fenêtre.
                  </div>
                )}
              </Panel>

              {/* ---- per ambassador ---- */}
              <Panel pad={false}>
                <div className="pp-between" style={{ padding: 'var(--pp-s4)', paddingBottom: 'var(--pp-s3)' }}>
                  <div className={s.sectionTitle} style={{ marginBottom: 0 }}>
                    Par ambassadeur <small>{acq.ambassadors?.length || 0}</small>
                  </div>
                </div>
                {acq.ambassadors?.length ? (
                  <div className={s.tableWrap}>
                    <table className={s.table}>
                      <thead>
                        <tr>
                          <th>Ambassadeur</th>
                          <th>Coût total</th>
                          <th>Activés</th>
                          <th>CPA</th>
                          <th>Valeur/joueur</th>
                          <th>ROI</th>
                          <th>Filleuls</th>
                          <th>Taux</th>
                          <th>Récomp. payées</th>
                          <th>Cachet</th>
                          <th>Misé</th>
                          <th>GGR</th>
                          <th>Bonus</th>
                        </tr>
                      </thead>
                      <tbody>
                        {acq.ambassadors.map((a, i) => (
                          <tr key={a.key}>
                            <td>
                              <span className={s.playerCell}>
                                <span className={s.rank}>{String(i + 1).padStart(2, '0')}</span>
                                {a.username}
                                {a.isAmbassador && <Badge tone="gold">AMB</Badge>}
                                {a.overValue && <Badge tone="crash" dot>STOP</Badge>}
                                {a.flagged > 0 && <Badge tone="crash" dot>{a.flagged} SIGNALÉ{a.flagged > 1 ? 'S' : ''}</Badge>}
                              </span>
                            </td>
                            <td className={`${s.num} ${s.gold}`}>{formatFCFA(a.spend)}</td>
                            <td className={`${s.num} ${s.mint}`}>{formatNumber(a.activated)}</td>
                            <td className={`${s.num} ${a.overValue ? s.crash : ''}`}>{cpaText(a)}</td>
                            <td className={s.num}>{formatFCFA(a.valuePerPlayer)}</td>
                            <td className={`${s.num} ${a.roi == null ? '' : a.roi >= 0 ? s.acid : s.crash}`}>{roiText(a)}</td>
                            <td className={s.num}>
                              {formatNumber(a.signups)}
                              {a.signupsConfirmed != null && a.signupsConfirmed < a.signups && (
                                <em className="pp-dim" style={{ fontStyle: 'normal', fontSize: 11 }}>
                                  {' '}
                                  ({formatNumber(a.signupsConfirmed)} code)
                                </em>
                              )}
                            </td>
                            <td className={s.num}>{a.activationRate}%</td>
                            <td className={`${s.num} ${s.gold}`}>
                              {formatFCFA(a.rewardsPaid)}
                              {a.rewardsPending > 0 && (
                                <em className="pp-dim" style={{ fontStyle: 'normal', fontSize: 11 }}>
                                  {' '}
                                  (+{formatFCFA(a.rewardsPending)} en attente)
                                </em>
                              )}
                            </td>
                            <td className={s.num}>{a.fee ? formatFCFA(a.fee) : '—'}</td>
                            <td className={s.num}>{formatFCFA(a.wagered)}</td>
                            <td className={`${s.num} ${s.mint}`}>{formatFCFA(a.ggr)}</td>
                            <td className={s.num}>{formatFCFA(a.bonusCost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className={s.empty}>
                    Aucun filleul sur la fenêtre. Les inscriptions liées à un code de parrainage apparaissent ici
                    automatiquement.
                  </div>
                )}
              </Panel>

              {/* ---- record a spend ---- */}
              <Panel>
                <div className={s.sectionTitle}>
                  Enregistrer une dépense <small>rend le CPA réel</small>
                  {acq.spendReady === false && <Badge tone="crash" dot>TABLE ABSENTE</Badge>}
                </div>
                <div className={s.spendForm}>
                  <Select label="Canal" options={CHANNELS} value={spendChannel} onChange={(e) => setSpendChannel(e.target.value)} />
                  <Input
                    label="Campagne"
                    placeholder="lancement-douala"
                    value={spendCampaign}
                    onChange={(e) => setSpendCampaign(e.target.value)}
                  />
                  <Input
                    label="Montant (FCFA)"
                    type="number"
                    min="1"
                    step="1"
                    inputMode="numeric"
                    placeholder="5000"
                    value={spendAmount}
                    onChange={(e) => setSpendAmount(e.target.value)}
                  />
                  <Input label="Date" type="date" max={todayISO()} value={spendDate} onChange={(e) => setSpendDate(e.target.value)} />
                  <Input label="Note (option)" placeholder="Boost story 3 jours" value={spendNote} onChange={(e) => setSpendNote(e.target.value)} />
                  <Button
                    variant="gold"
                    className={s.spendSubmit}
                    disabled={busy || !spendCampaign.trim() || !(Number(spendAmount) > 0) || !spendDate}
                    onClick={async () => {
                      const ok = await runAction(
                        'record_campaign_spend',
                        {
                          channel: spendChannel,
                          campaign: spendCampaign.trim(),
                          amount: Number(spendAmount),
                          spendDate,
                          note: spendNote.trim() || null,
                        },
                        'Dépense enregistrée.'
                      );
                      if (ok) {
                        setSpendCampaign('');
                        setSpendAmount('');
                        setSpendNote('');
                      }
                    }}
                  >
                    Enregistrer
                  </Button>
                </div>
                <p className="pp-dim" style={{ fontSize: 12, marginTop: 12, lineHeight: 1.5 }}>
                  La campagne doit reprendre le <code>utm_campaign</code> du lien ; sur le canal «&nbsp;Ambassadeur&nbsp;»,
                  mettre son nom d’utilisateur — la dépense atterrit alors sur sa ligne, jamais deux fois. Chaque franc
                  enregistré ici est divisé par les joueurs activés du même canal / campagne : sans ligne de dépense, le
                  CPA reste <b>«&nbsp;—&nbsp;»</b>, la console n’estime jamais un coût.
                </p>

                {acq.spendLog?.length > 0 && (
                  <div className={s.tableWrap} style={{ marginTop: 'var(--pp-s4)' }}>
                    <table className={s.table}>
                      <thead>
                        <tr><th>Date</th><th>Canal</th><th>Campagne</th><th>Montant</th><th>Note</th><th>Action</th></tr>
                      </thead>
                      <tbody>
                        {acq.spendLog.map((sp) => (
                          <tr key={sp.id}>
                            <td className="pp-muted">{sp.spendDate}</td>
                            <td>{CHANNEL_LABEL[sp.channel] || sp.channel}</td>
                            <td>{sp.campaign}</td>
                            <td className={`${s.num} ${s.gold}`}>{formatFCFA(sp.amount)}</td>
                            <td className="pp-muted">{sp.note || '—'}</td>
                            <td>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => runAction('delete_campaign_spend', { id: sp.id }, 'Dépense supprimée.')}
                              >
                                Supprimer
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </>
          )}
        </div>
      )}

      {/* ================= OVERVIEW ================= */}
      {tab === 'overview' && (
        <div className="pp-stack pp-gap-6">
          <div className={`${s.kpiBand} ${s.kpiBand4}`}>
            <Metric hero tone="gold" label="Revenu total" value={compact(p.totalRevenue)} unit="FCFA" sub={formatFCFA(p.totalRevenue)} />
            <Metric tone="mint" label="Bénéfice net" value={compact(p.netProfit)} unit="FCFA" sub={`Marge ${p.profitMargin ?? 0}%`} />
            <Metric label="Joueurs actifs" value={formatNumber(g.activePlayers)} sub={`${formatNumber(u.activeUsers)} actifs / 24h`} />
            <Metric tone="gold" label="Marge maison" value={`${p.houseEdge ?? data.houseEdge ?? PUBLISHED_EDGE}`} unit="%" sub="Transparente & vérifiable" />
          </div>

          <div className={s.grid2}>
            <div className={s.chartCard}>
              <div className={s.chartHead}>
                <div className={s.chartLead}>
                  <span className={s.kpiLabel}>Revenus vs versements · {TIMEFRAMES.find((t) => t.value === timeframe)?.label}</span>
                  <span className={s.chartLeadNum}>{compact(seriesRevenue)}<em>FCFA</em></span>
                </div>
                <div className={s.legend}>
                  <span><i className={s.legendDot} style={{ background: 'var(--pp-gold-grad-h)' }} />Revenu</span>
                  <span><i className={s.legendDot} style={{ background: 'var(--pp-win)' }} />Versé</span>
                </div>
              </div>
              <RevenueChart labels={series.labels} revenue={series.revenue} payouts={series.payouts} />
            </div>

            <Panel>
              <div className={s.sectionTitle}>État de la manche</div>
              <div className={s.ledgerHero}>
                <span className={s.ledgerHeroNum}>{formatMultiplier(g.multiplier || 1)}</span>
                <span className={s.ledgerHeroLbl}>Multiplicateur<br />en cours</span>
              </div>
              <div className={s.ledger}>
                <div className={s.ledgerRow}><span>Manche</span><b className={s.gold}>#{formatNumber(g.currentRound)}</b></div>
                <div className={s.ledgerRow}><span>Dernier crash</span><b className={s.mint}>{formatMultiplier(g.crashPoint || 0)}</b></div>
                <div className={s.ledgerRow}><span>Mises · 24h</span><b>{formatFCFA(g.totalBets)}</b></div>
              </div>
              <div className="pp-stack pp-gap-3" style={{ marginTop: 'var(--pp-s4)' }}>
                <span className={s.kpiLabel}>Actions rapides</span>
                <div className={s.actionsRow}>
                  <Button size="sm" variant="ghost" disabled={busy || g.isPaused} onClick={() => runAction('pause_game', {}, 'Jeu mis en pause.')}>Pause</Button>
                  <Button size="sm" variant="mint" disabled={busy || !g.isPaused} onClick={() => runAction('resume_game', {}, 'Jeu relancé.')}>Reprendre</Button>
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirmStop(true)}>Arrêt d’urgence</Button>
                </div>
              </div>
            </Panel>
          </div>
        </div>
      )}

      {/* ================= PROFITABILITY ================= */}
      {tab === 'profitability' && (
        <div className="pp-stack pp-gap-6">
          <div className={s.sectionHead}>
            <div>
              <span className={s.eyebrow}><i />Analytique</span>
              <h2 className={s.h2}>Rentabilité <small>{TIMEFRAMES.find((t) => t.value === timeframe)?.label}</small></h2>
            </div>
            <div className={s.toolbar}>
              {TIMEFRAMES.map((t) => (
                <button key={t.value} className={`${s.tinyBtn} ${timeframe === t.value ? s.on : ''}`} onClick={() => setTimeframe(t.value)}>
                  {t.label}
                </button>
              ))}
              <button className={s.tinyBtn} onClick={() => setShowSensitive((v) => !v)}>
                {showSensitive ? 'Masquer' : 'Révéler'} sensible
              </button>
            </div>
          </div>

          {/* headline metrics */}
          <div className={`${s.kpiBand} ${s.kpiBand4}`}>
            <Metric hero tone="gold" label={`Revenu · ${TIMEFRAMES.find((t) => t.value === timeframe)?.label}`} value={compact(seriesRevenue)} unit="FCFA" sub={formatFCFA(seriesRevenue)} />
            <Metric label="Versements" value={compact(seriesPayouts)} unit="FCFA" sub={formatFCFA(seriesPayouts)} />
            <Metric tone="mint" label="Bénéfice net" value={showSensitive ? compact(seriesProfit) : '••••'} unit={showSensitive ? 'FCFA' : ''} sub={showSensitive ? formatFCFA(seriesProfit) : 'Masqué'} />
            <Metric tone="gold" label="Projection mensuelle" value={showSensitive ? compact(p.monthlyProjection) : '••••'} unit={showSensitive ? 'FCFA' : ''} sub={showSensitive ? 'Estimation 30 jours' : 'Masqué'} />
          </div>

          <div className={s.chartCard}>
            <div className={s.chartHead}>
              <div className={s.chartLead}>
                <span className={s.kpiLabel}>Tendance des revenus · {TIMEFRAMES.find((t) => t.value === timeframe)?.label}</span>
                <span className={s.chartLeadNum}>{compact(seriesRevenue)}<em>FCFA</em></span>
              </div>
              <div className={s.legend}>
                <span><i className={s.legendDot} style={{ background: 'var(--pp-gold-grad-h)' }} />Revenu</span>
                <span><i className={s.legendDot} style={{ background: 'var(--pp-win)' }} />Versé</span>
              </div>
            </div>
            <RevenueChart labels={series.labels} revenue={series.revenue} payouts={series.payouts} />
          </div>

          <div className={s.grid2}>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>Bénéfice net par période</div>
              <ProfitBars labels={series.labels} profit={series.profit} />
            </div>
            <div className={s.chartCard}>
              <div className={s.sectionTitle}>Versements par méthode <small>24h</small></div>
              <MethodBars data={data.payoutMethods || {}} />
            </div>
          </div>

          <div className={s.chartCard}>
            <div className={s.sectionTitle}>Indicateurs clés</div>
            <div className={s.grid3} style={{ paddingTop: 8 }}>
              <MeterRing value={p.profitMargin ?? 0} label="Marge bénéf." tone="mint" />
              <MeterRing value={p.houseEdge ?? 0} label="Marge maison" tone="gold" max={20} sub={`${p.houseEdge ?? 0}%`} />
              <MeterRing value={p.crashRate ?? 0} label="Taux de crash" tone="crash" />
              <div className="pp-center pp-stack pp-gap-2" style={{ textAlign: 'center' }}>
                <StatTile label="Mise moyenne" value={formatFCFA(p.averageBetAmount)} tone="plain" />
                <StatTile label="Total des paris" value={formatNumber(p.totalBets)} tone="gold" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= LIVE PLAYERS ================= */}
      {tab === 'live' && (
        <div className="pp-stack pp-gap-5">
          <Panel pad={false}>
            <div className="pp-between" style={{ padding: 'var(--pp-s4)', paddingBottom: 'var(--pp-s3)' }}>
              <div className={s.sectionTitle} style={{ marginBottom: 0 }}>
                Joueurs en direct <small>{data.liveUsers?.length || 0} en ligne</small>
              </div>
              <Badge tone="mint" dot>LIVE</Badge>
            </div>
            {data.liveUsers && data.liveUsers.length > 0 ? (
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th>Joueur</th><th>Solde</th><th>Paris récents</th><th>Dernière activité</th><th>Statut</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.liveUsers.map((pl) => (
                      <tr key={pl.id}>
                        <td>{pl.username}</td>
                        <td className={`${s.num} ${s.gold}`}>{formatFCFA(pl.balance)}</td>
                        <td className={s.num}>{formatNumber(pl.recent_bets)}</td>
                        <td className="pp-muted">{relTime(pl.last_active)}</td>
                        <td><Badge tone="mint" dot>En ligne</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={s.empty}>Aucun joueur actif pour le moment. La présence en direct est diffusée par le serveur de jeu.</div>
            )}
          </Panel>

          <Panel pad={false}>
            <div className="pp-between" style={{ padding: 'var(--pp-s4)', paddingBottom: 'var(--pp-s3)' }}>
              <div className={s.sectionTitle} style={{ marginBottom: 0 }}>
                Joueurs bloqués <small>{data.blockedUsers?.length || 0}</small>
              </div>
            </div>
            {data.blockedUsers && data.blockedUsers.length > 0 ? (
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead>
                    <tr><th>Joueur</th><th>Solde</th><th>Bloqué</th><th>Raison</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {data.blockedUsers.map((bu) => (
                      <tr key={bu.id}>
                        <td>{bu.username}</td>
                        <td className={`${s.num} ${s.crash}`}>{formatFCFA(bu.balance)}</td>
                        <td className="pp-muted">{relTime(bu.blocked_at)}</td>
                        <td className="pp-muted">{bu.blocked_reason || '—'}</td>
                        <td>
                          <Button size="sm" variant="mint" disabled={busy} onClick={() => runAction('unblock_user', { userId: bu.id }, 'Joueur débloqué.')}>
                            Débloquer
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={s.empty}>Aucun joueur bloqué.</div>
            )}
          </Panel>
        </div>
      )}

      {/* ================= GAME CONTROL ================= */}
      {tab === 'game' && (
        <div className="pp-stack pp-gap-6">
          <div>
            <span className={s.eyebrow}><i />Manche en cours</span>
            <div className={`${s.kpiBand} ${s.kpiBand4}`} style={{ marginTop: 'var(--pp-s3)' }}>
              <Metric tone="gold" label="Manche" value={`#${formatNumber(g.currentRound)}`} />
              <Metric tone={gameOn ? 'mint' : 'plain'} label="État" value={(g.gameState || 'hors ligne').toUpperCase()} />
              <Metric tone="mint" label="Point de crash" value={formatMultiplier(g.crashPoint || 0)} />
              <Metric tone="gold" label="Multiplicateur" value={formatMultiplier(g.multiplier || 1)} />
            </div>
          </div>
          <div>
            <span className={s.eyebrow}><i />Volume & marge · 24h</span>
            <div className={s.kpiBand} style={{ marginTop: 'var(--pp-s3)' }}>
              <Metric label="Joueurs actifs" value={formatNumber(g.activePlayers)} />
              <Metric tone="gold" label="Mises · 24h" value={compact(g.totalBets)} unit="FCFA" />
              <Metric tone="gold" label="Avantage maison" value={`${g.houseAdvantage ?? data.houseEdge ?? PUBLISHED_EDGE}`} unit="%" />
            </div>
          </div>

          <Panel>
            <div className={s.sectionTitle}>Commandes de jeu</div>
            <div className={s.actionsRow}>
              <Button variant="ghost" disabled={busy || g.isPaused} onClick={() => runAction('pause_game', {}, 'Jeu mis en pause.')}>Mettre en pause</Button>
              <Button variant="mint" disabled={busy || !g.isPaused} onClick={() => runAction('resume_game', {}, 'Jeu relancé.')}>Reprendre</Button>
              <Button variant="danger" disabled={busy} onClick={() => setConfirmStop(true)}>Arrêt d’urgence</Button>
            </div>
            <p className="pp-dim" style={{ fontSize: 12, marginTop: 12 }}>
              Les commandes agissent sur le serveur de jeu temps réel. Un backend de contrôle doit être connecté au déploiement.
            </p>
          </Panel>

          <Panel>
            <div className={s.sectionTitle}>Forcer un point de crash <small>à utiliser avec prudence</small></div>
            <div className="pp-row pp-gap-3 pp-wrap" style={{ alignItems: 'flex-end' }}>
              <div className={s.miniInput}>
                <Input
                  label="Point de crash (×)"
                  type="number"
                  step="0.01"
                  min="1"
                  max="100"
                  inputMode="decimal"
                  placeholder="2.50"
                  value={crashInput}
                  onChange={(e) => setCrashInput(e.target.value)}
                />
              </div>
              <Button
                variant="gold"
                disabled={busy || !(parseFloat(crashInput) >= 1)}
                onClick={async () => {
                  const v = parseFloat(crashInput);
                  const ok = await runAction('set_crash_point', { crashPoint: v }, `Point de crash fixé à ${v}×.`);
                  if (ok) setCrashInput('');
                }}
              >
                Définir
              </Button>
            </div>
          </Panel>
        </div>
      )}

      {/* ================= USERS ================= */}
      {tab === 'users' && (
        <div className="pp-stack pp-gap-6">
          <div className={s.kpiBand}>
            <Metric tone="gold" label="Utilisateurs" value={formatNumber(u.totalUsers)} sub="Comptes créés" />
            <Metric tone="mint" label="Actifs · 24h" value={formatNumber(u.activeUsers)} sub="Fenêtre glissante" />
            <Metric label="Nouveaux aujourd’hui" value={formatNumber(u.newUsersToday)} sub="Depuis minuit" />
          </div>

          <div>
            <span className={s.eyebrow}><i />Modération</span>
            <h2 className={s.h2} style={{ marginBottom: 'var(--pp-s4)' }}>Meilleurs joueurs</h2>
            <Panel pad={false}>
            {u.topPlayers && u.topPlayers.length > 0 ? (
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead>
                    <tr><th>Joueur</th><th>Solde</th><th>Paris</th><th>Gains</th><th>Activité</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {u.topPlayers.map((pl, i) => (
                      <tr key={pl.id}>
                        <td><span className={s.playerCell}><span className={s.rank}>{String(i + 1).padStart(2, '0')}</span>{pl.username}</span></td>
                        <td className={`${s.num} ${s.gold}`}>{formatFCFA(pl.balance)}</td>
                        <td className={s.num}>{formatNumber(pl.totalBets)}</td>
                        <td className={`${s.num} ${s.mint}`}>{formatFCFA(pl.totalWinnings)}</td>
                        <td className="pp-muted">{pl.lastActive ? relTime(pl.lastActive) : '—'}</td>
                        <td>
                          <div className="pp-row pp-gap-2">
                            {pl.blocked ? (
                              <Button size="sm" variant="mint" disabled={busy} onClick={() => runAction('unblock_user', { userId: pl.id }, 'Joueur débloqué.')}>Débloquer</Button>
                            ) : (
                              <Button size="sm" variant="danger" disabled={busy} onClick={() => { setBlockTarget(pl); setBlockReason(''); }}>Bloquer</Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={s.empty}>Aucun joueur à afficher.</div>
            )}
            </Panel>
          </div>
        </div>
      )}

      {/* ================= SECURITY ================= */}
      {/* ================= TOURNOIS & OBJECTIFS ================= */}
      {tab === 'events' && <AdminEvents token={token} />}

      {/* ================= PAIEMENTS & KYC (LA CAISSE) ================= */}
      {/* Own endpoint, own poll: /api/admin/payouts. Deliberately NOT folded
          into the analytics payload — a payout queue is an operational surface
          that must stay readable even when an analytics query is failing. */}
      {tab === 'payouts' && <AdminPayouts token={token} />}

      {/* ================= SECURITY ================= */}
      {tab === 'security' && (
        <div className="pp-stack pp-gap-6">
          {sec ? (
            <div className={s.kpiBand}>
              <Metric tone="mint" label="Niveau de sécurité" value={sec.securityLevel} />
              <Metric label="Connexions échouées" value={formatNumber(sec.failedLoginAttempts)} />
              <Metric tone="gold" label="IP bloquées" value={formatNumber(sec.blockedIPs)} />
              <Metric tone={sec.activeThreats > 0 ? 'gold' : 'plain'} label="Menaces actives" value={formatNumber(sec.activeThreats)} />
            </div>
          ) : (
            <Panel>
              <div className={s.empty} style={{ padding: 'var(--pp-s5)' }}>
                Les métriques de sécurité sont fournies par le serveur de jeu et ne sont pas connectées à ce déploiement.
              </div>
            </Panel>
          )}

          <Panel>
            <div className={s.sectionTitle}>Actions de sécurité</div>
            <div className={s.actionsRow}>
              <Button variant="ghost" disabled={busy} onClick={() => runAction('security_scan', {}, 'Analyse de sécurité lancée.')}>Lancer une analyse</Button>
              <Button variant="danger" disabled={busy} onClick={() => { setIpVal(''); setIpReason(''); setIpOpen(true); }}>Bloquer une IP</Button>
            </div>
            {sec?.lastSecurityScan && (
              <p className="pp-dim" style={{ fontSize: 12, marginTop: 12 }}>
                Dernière analyse : {relTime(sec.lastSecurityScan)}
              </p>
            )}
          </Panel>
        </div>
      )}

      {/* ---- Emergency stop confirm ---- */}
      <Modal
        open={confirmStop}
        onClose={() => setConfirmStop(false)}
        title="Arrêt d’urgence"
        footer={
          <div className="pp-row pp-gap-2" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setConfirmStop(false)}>Annuler</Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={async () => {
                const ok = await runAction('emergency_stop', {}, 'Arrêt d’urgence déclenché.');
                if (ok) setConfirmStop(false);
              }}
            >
              Arrêter maintenant
            </Button>
          </div>
        }
      >
        <p className="pp-muted" style={{ fontSize: 14 }}>
          Cela fera immédiatement crasher la manche en cours. Cette action est irréversible. Confirmer ?
        </p>
      </Modal>

      {/* ---- Block user modal ---- */}
      <Modal
        open={!!blockTarget}
        onClose={() => setBlockTarget(null)}
        title={blockTarget ? `Bloquer ${blockTarget.username}` : 'Bloquer'}
        footer={
          <div className="pp-row pp-gap-2" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setBlockTarget(null)}>Annuler</Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={blockReason.trim().length < 3}
              onClick={async () => {
                const ok = await runAction('block_user', { userId: blockTarget.id, reason: blockReason.trim() }, 'Joueur bloqué.');
                if (ok) setBlockTarget(null);
              }}
            >
              Bloquer
            </Button>
          </div>
        }
      >
        <Input
          label="Motif du blocage"
          placeholder="Ex. comportement automatisé"
          value={blockReason}
          onChange={(e) => setBlockReason(e.target.value)}
          hint="Minimum 3 caractères — journalisé."
        />
      </Modal>

      {/* ---- Block IP modal ---- */}
      <Modal
        open={ipOpen}
        onClose={() => setIpOpen(false)}
        title="Bloquer une adresse IP"
        footer={
          <div className="pp-row pp-gap-2" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setIpOpen(false)}>Annuler</Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={!ipVal.trim() || ipReason.trim().length < 3}
              onClick={async () => {
                const ok = await runAction('block_ip', { ipAddress: ipVal.trim(), reason: ipReason.trim() }, `IP ${ipVal.trim()} bloquée.`);
                if (ok) setIpOpen(false);
              }}
            >
              Bloquer l’IP
            </Button>
          </div>
        }
      >
        <div className="pp-stack pp-gap-3">
          <Input label="Adresse IP" placeholder="192.168.0.1" value={ipVal} onChange={(e) => setIpVal(e.target.value)} />
          <Input label="Motif" placeholder="Ex. activité suspecte" value={ipReason} onChange={(e) => setIpReason(e.target.value)} hint="Minimum 3 caractères." />
        </div>
      </Modal>
    </div>
  );
}
