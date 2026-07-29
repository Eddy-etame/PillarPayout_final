'use client';
// Community Goals — AURUM port of the legacy CommunityPage + CommunityGoalsInterface.
// Preserves every real feature: active / your / completed goals, progress toward
// shared targets, reward types, participant + contribution counts, live time
// remaining, per-goal detail modal, and a contribute/join flow — rebuilt in the
// AURUM design system (shared @/components/ui + .pp-* classes, FCFA, French-first).

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { formatFCFA, formatNumber, formatMultiplier } from '@/lib/format';
import { Button, Card, Panel, Input, Badge, StatTile, Tabs, Spinner, Modal, useToast } from '@/components/ui';
import { fetchCommunityGoals, fetchUserCommunityGoals, contributeToGoal } from '@/lib/community';
import { Reveal, CountUp, ScrollProgress } from '@/components/motion/Reveal';
import { useBarFill } from '@/hooks/useCountUp';
import styles from './community.module.css';

/* ---- tiny inline icon set (decorative; brand logo is always the PNG) ------ */
const I = ({ d, size = 16, ...p }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>{d}</svg>
);
const IconTarget = (p) => <I {...p} d={<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.5" /></>} />;
const IconUsers = (p) => <I {...p} d={<><path d="M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1" /><circle cx="9" cy="7" r="3.2" /><path d="M22 19v-1a4 4 0 0 0-3-3.8" /><path d="M16 3.5a4 4 0 0 1 0 7" /></>} />;
const IconClock = (p) => <I {...p} d={<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>} />;
const IconTrophy = (p) => <I {...p} d={<><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z" /><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" /></>} />;
const IconTrend = (p) => <I {...p} d={<><path d="M3 17l6-6 4 4 7-7" /><path d="M17 8h4v4" /></>} />;
const IconGift = (p) => <I {...p} d={<><path d="M20 12v9H4v-9M2 7h20v5H2zM12 22V7M12 7S10.5 3 8 3a2.5 2.5 0 0 0 0 5M12 7s1.5-4 4-4a2.5 2.5 0 0 1 0 5" /></>} />;
const IconSpark = (p) => <I {...p} d={<><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" /></>} />;
const IconRefresh = (p) => <I {...p} d={<><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5" /></>} />;
const IconContrib = (p) => <I {...p} d={<><path d="M12 20V10M6 20v-6M18 20V6" /></>} />;
const IconCheck = (p) => <I {...p} d={<><path d="M20 6 9 17l-5-5" /></>} />;

/* ---- reward + time helpers ------------------------------------------------ */
function rewardMeta(type, value) {
  const mult = Number(value);
  const mtxt = Number.isInteger(mult) ? `${mult}×` : formatMultiplier(mult);
  switch (type) {
    case 'bonus_multiplier': return { label: `${mtxt} bonus`, Icon: IconTrend };
    case 'free_bet': return { label: `Pari gratuit ${formatFCFA(value)}`, Icon: IconGift };
    case 'cash_reward': return { label: `${formatFCFA(value)} en cash`, Icon: IconTrophy };
    case 'special_feature': return { label: 'Fonction spéciale', Icon: IconSpark };
    default: return { label: `${formatFCFA(value)} de bonus`, Icon: IconGift };
  }
}

function timeLeft(endTime, now) {
  if (!endTime) return { text: '—', expired: false, urgent: false };
  const diff = new Date(endTime).getTime() - now;
  if (diff <= 0) return { text: 'Expiré', expired: true, urgent: true };
  const d = Math.floor(diff / 86400000);
  const h = Math.floor((diff % 86400000) / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const text = d > 0 ? `${d}j ${h}h` : h > 0 ? `${h}h ${m}min` : `${m}min`;
  return { text, expired: false, urgent: diff < 3 * 3600000 };
}

const pct = (cur, tgt) => Math.max(0, Math.min(100, tgt > 0 ? (cur / tgt) * 100 : 0));
const fmtDate = (v) => {
  if (!v) return '—';
  try { return new Date(v).toLocaleDateString('fr-CM', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  catch { return '—'; }
};

/* ---- progress bar (modal detail view) ------------------------------------ */
function Progress({ goal }) {
  const p = pct(goal.currentAmount, goal.targetAmount);
  const done = p >= 100 || goal.status === 'completed';
  return (
    <div className={styles.progress}>
      <div className={styles.progTop}>
        <span className={styles.amounts}>
          <b>{formatFCFA(goal.currentAmount)}</b> <span className={styles.of}>/ {formatFCFA(goal.targetAmount)}</span>
        </span>
        <span className={`${styles.pct} ${done ? styles.pctDone : ''}`}>{Math.round(p)}%</span>
      </div>
      <div className={styles.track} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={`Progression : ${Math.round(p)}%`}>
        <div className={`${styles.fill} ${done ? styles.fillDone : ''}`} style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

/* ---- FEATURED goal — the lead of the list, monumental + editorial -------- */
function FeaturedGoal({ goal, allowContribute, joined, onOpen }) {
  const rw = rewardMeta(goal.rewardType, goal.rewardValue);
  const t = timeLeft(goal.endTime, Date.now());
  const p = pct(goal.currentAmount, goal.targetAmount);
  const done = goal.status === 'completed' || p >= 100;
  const { ref: barRef, width } = useBarFill(p);
  return (
    <Reveal as="article" variant="up" className={`${styles.featured} ${done ? styles.featuredDone : ''}`}>
      <div className={styles.featLead}>
        <span className={styles.featEyebrow}>
          {!done && <span className={styles.liveDot} aria-hidden="true" />}
          {done ? 'Objectif accompli' : 'Objectif en vedette'}
        </span>
        <h2 className={styles.featTitle}>{goal.title}</h2>
        <p className={styles.featDesc}>{goal.description}</p>

        <div className={styles.featReward}>
          <rw.Icon size={15} />
          <span className={styles.featRewardLbl}>Récompense collective</span>
          <b>{rw.label}</b>
        </div>

        <div className={styles.featMeta}>
          <span className={styles.metaItem}><IconUsers size={14} /> <b>{formatNumber(goal.participantCount)}</b> {goal.participantCount === 1 ? 'joueur' : 'joueurs'}</span>
          <span className={styles.metaItem}><IconContrib size={14} /> <b>{formatNumber(goal.contributionCount)}</b> contributions</span>
          {done ? (
            <span className={styles.metaItem}><IconCheck size={14} /> Terminé</span>
          ) : (
            <span className={`${styles.metaItem} ${t.urgent ? styles.urgent : ''}`}><IconClock size={14} /> <b>{t.text}</b> restant</span>
          )}
        </div>

        {joined && (
          <span className={styles.joined}><IconCheck size={14} /> Vous participez à cet objectif</span>
        )}

        <div className={styles.featCta}>
          {allowContribute ? (
            <Button variant={done ? 'mint' : 'gold'} onClick={() => onOpen(goal)}>Contribuer</Button>
          ) : (
            <Button variant="ghost" onClick={() => onOpen(goal)}>Voir les détails</Button>
          )}
        </div>
      </div>

      <div className={styles.featNumeral} aria-hidden="true">
        <CountUp
          as="span"
          className={`${styles.bigPct} ${done ? styles.bigPctDone : ''}`}
          value={p}
          duration={1400}
          format={(v) => Math.round(v)}
          suffix={<i>%</i>}
        />
        <span className={styles.featAmounts}>
          <CountUp as="b" value={goal.currentAmount} format={formatFCFA} />
          <span>sur {formatFCFA(goal.targetAmount)}</span>
        </span>
      </div>

      <div
        className={styles.featTrack}
        ref={barRef}
        role="progressbar"
        aria-valuenow={Math.round(p)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${goal.title} — progression ${Math.round(p)}%`}
      >
        <div className={`${styles.featFill} ${done ? styles.featFillDone : ''}`} style={{ width }} />
      </div>
    </Reveal>
  );
}

/* ---- LEDGER row — the rest of the goals, no boxes, pure hierarchy -------- */
function GoalRow({ goal, index, joined, onOpen }) {
  const rw = rewardMeta(goal.rewardType, goal.rewardValue);
  const t = timeLeft(goal.endTime, Date.now());
  const p = pct(goal.currentAmount, goal.targetAmount);
  const done = goal.status === 'completed' || p >= 100;
  const { ref: barRef, width } = useBarFill(p);
  const open = () => onOpen(goal);
  return (
    <Reveal
      as="article"
      className={styles.row}
      delay={Math.min((index - 2) * 70, 420)}
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
    >
      <span className={styles.rowIndex}>{String(index).padStart(2, '0')}</span>

      <div className={styles.rowMain}>
        <div className={styles.rowHead}>
          <h3 className={styles.rowTitle}>{goal.title}</h3>
          <span className={styles.rowReward}><rw.Icon size={12} /> {rw.label}</span>
        </div>
        <div className={styles.rowTrack} ref={barRef}>
          <div className={`${styles.rowFill} ${done ? styles.rowFillDone : ''}`} style={{ width }} />
        </div>
        <div className={styles.rowMeta}>
          <span className={styles.rowAmt}><b>{formatFCFA(goal.currentAmount)}</b> / {formatFCFA(goal.targetAmount)}</span>
          <span className={styles.rowSep}>·</span>
          <span>{formatNumber(goal.participantCount)} joueurs</span>
          {!done && (<><span className={styles.rowSep}>·</span><span className={t.urgent ? styles.urgent : ''}>{t.text}</span></>)}
          {joined && (<><span className={styles.rowSep}>·</span><span className={styles.rowJoined}><IconCheck size={12} /> Vous participez</span></>)}
        </div>
      </div>

      <CountUp
        as="span"
        className={`${styles.rowPct} ${done ? styles.rowPctDone : ''}`}
        value={p}
        format={(v) => Math.round(v)}
        suffix={<i>%</i>}
      />
      <span className={styles.rowArrow} aria-hidden="true">→</span>
    </Reveal>
  );
}

/* ---- empty state --------------------------------------------------------- */
// Honest and inviting, in the product's voice. No invented goal ever stands in
// for a real one — when there is nothing, the page says there is nothing.
function Empty({ title, children, action }) {
  return (
    <Panel className={styles.empty}>
      <IconTarget size={40} className={styles.emptyIcon} />
      {title && <p className={styles.emptyTitle}>{title}</p>}
      <p className="pp-muted" style={{ margin: 0 }}>{children}</p>
      {action}
    </Panel>
  );
}

/* ---- page ---------------------------------------------------------------- */
export default function CommunityPage() {
  const toast = useToast();
  const { user, loading: authLoading } = useAuth();

  const [data, setData] = useState({ active: [], completed: [], unavailable: false });
  const [userGoals, setUserGoals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('active');
  const [now, setNow] = useState(() => Date.now());
  const [selected, setSelected] = useState(null);
  const [amount, setAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchCommunityGoals(user?.id ?? null);
      setData(res);
      if (user?.id) {
        const mine = await fetchUserCommunityGoals(user.id);
        setUserGoals(mine);
      } else {
        setUserGoals([]);
      }
    } catch (e) {
      setError('Impossible de charger les objectifs communautaires. Réessayez.');
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => { if (!authLoading) load(); }, [authLoading, load]);

  // Live "temps restant" — 30s cadence keeps minute-precision fresh cheaply.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const userGoalIds = useMemo(() => new Set(userGoals.map((g) => g.id)), [userGoals]);

  const summary = useMemo(() => {
    const active = data.active || [];
    return {
      pooled: active.reduce((s, g) => s + g.currentAmount, 0),
      target: active.reduce((s, g) => s + g.targetAmount, 0),
      activeCount: active.length,
      participants: active.reduce((s, g) => s + (g.participantCount || 0), 0),
      completed: (data.completed || []).length,
    };
  }, [data]);

  const tabs = useMemo(() => {
    const items = [{ value: 'active', label: `Actifs · ${data.active?.length || 0}` }];
    if (user) items.push({ value: 'mine', label: `Mes objectifs · ${userGoals.length}` });
    items.push({ value: 'completed', label: `Terminés · ${data.completed?.length || 0}` });
    return items;
  }, [data, user, userGoals.length]);

  // If a signed-out user is on the "mine" tab, bounce them back to Actifs.
  useEffect(() => { if (!user && tab === 'mine') setTab('active'); }, [user, tab]);

  const openGoal = (goal) => { setSelected(goal); setAmount(''); };
  const closeGoal = () => setSelected(null);

  // Real money leaves the wallet here. The client validates for a fast, kind
  // error message; the server re-validates every bound and is the only thing
  // that can actually move the balance (adjust_balance() inside the API route).
  const submitContribution = async () => {
    if (!selected) return;
    const amt = parseFloat(amount);
    if (!Number.isFinite(amt) || amt <= 0) { toast.error('Entrez un montant valide.'); return; }
    if (selected.minBetAmount && amt < selected.minBetAmount) { toast.error(`Le minimum est ${formatFCFA(selected.minBetAmount)}.`); return; }
    if (selected.maxBetAmount && amt > selected.maxBetAmount) { toast.error(`Le maximum est ${formatFCFA(selected.maxBetAmount)}.`); return; }

    setSubmitting(true);
    try {
      const r = await contributeToGoal({ goalId: selected.id, amount: amt });
      if (r.ok) {
        toast.success(
          r.data?.completed
            ? `Objectif atteint ! ${formatFCFA(amt)} — la récompense est débloquée.`
            : `${formatFCFA(amt)} ajoutés à la cagnotte. Merci.`
        );
        closeGoal();
        load();
      } else {
        toast.error(r.message || "La contribution n'a pas pu être enregistrée.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const list = tab === 'active' ? data.active : tab === 'completed' ? data.completed : userGoals;
  const allowContribute = tab === 'active';
  const emptyState = {
    active: {
      title: 'Aucun objectif ouvert — pour l’instant.',
      body: 'La première cagnotte partagée n’a pas encore été lancée. Quand elle le sera, elle s’affichera ici avec sa progression au franc près, en direct.',
    },
    mine: {
      title: 'Vous n’avez encore rien mis dans la cagnotte.',
      body: 'Dès votre première contribution à un objectif actif, elle apparaît ici — montant, part et récompense à la clé.',
    },
    completed: {
      title: 'Aucun objectif atteint pour le moment.',
      body: 'Le premier objectif rempli reste affiché ici, définitivement, avec le montant réellement collecté.',
    },
  }[tab];

  const selReward = selected ? rewardMeta(selected.rewardType, selected.rewardValue) : null;
  const selTime = selected ? timeLeft(selected.endTime, now) : null;

  return (
    <main className={`pp-container ${styles.wrap}`}>
      <ScrollProgress />
      {/* hero — editorial, un-boxed */}
      <header className={`pp-atmos ${styles.hero}`}>
        <span className={styles.heroGlow} aria-hidden="true" />
        <Reveal as="span" className="pp-eyebrow">Communauté PillarPayout</Reveal>
        <Reveal as="h1" variant="up" delay={70} className={styles.title}>
          Grimpez <span className={styles.titleGold}>ensemble.</span><br />Gagnez ensemble.
        </Reveal>
        <Reveal as="p" delay={150} className={styles.lede}>
          Unissez vos forces pour remplir des cagnottes partagées et débloquer des récompenses pour toute la
          communauté. Chaque encaissement pendant un objectif actif fait monter la barre.
        </Reveal>
        <Reveal as="div" delay={230} className={styles.heroTags}>
          <Badge tone="gold" dot>Objectifs partagés</Badge>
          <Badge tone="mint">Récompenses collectives</Badge>
          <Badge>Provablement équitable</Badge>
          {data.unavailable && <Badge tone="crash">Service momentanément indisponible</Badge>}
        </Reveal>
      </header>

      {/* summary — asymmetric editorial band, one dominant number.
          Every figure below is a live sum of the contributions ledger. There is
          no demo dataset behind it any more: a zero here means zero, which is
          the only number that can be screenshotted without lying. */}
      <Reveal as="section" variant="up" className={styles.band} aria-label="Résumé communautaire">
        <div className={styles.bandHero}>
          {/* A monumental gold "0 FCFA" reads as a dead product. When nothing
              has been pledged yet, name the goal that is waiting instead — the
              truth, and a better invitation. */}
          {summary.pooled > 0 ? (
            <>
              <span className={styles.bandLabel}>Cagnotte communautaire active</span>
              <CountUp as="span" className={styles.bandValue} value={summary.pooled} duration={1500} format={formatFCFA} />
            </>
          ) : summary.target > 0 ? (
            <>
              <span className={styles.bandLabel}>Objectif à remplir</span>
              <CountUp as="span" className={styles.bandValue} value={summary.target} duration={1500} format={formatFCFA} />
              <span className={styles.bandNote}>La cagnotte est encore vide. Le premier franc sera le vôtre.</span>
            </>
          ) : (
            <>
              <span className={styles.bandLabel}>Cagnotte communautaire</span>
              <span className={`${styles.bandValue} ${styles.bandWord}`}>Aucune ouverte</span>
              <span className={styles.bandNote}>
                Dès qu’un objectif est lancé, sa cagnotte s’affiche ici et monte à chaque contribution réelle.
              </span>
            </>
          )}
        </div>
        <dl className={styles.bandStats}>
          <div>
            <dt className={styles.bandLabel}>Objectifs actifs</dt>
            <CountUp as="dd" className={styles.bandNum} value={summary.activeCount} format={formatNumber} />
          </div>
          <div>
            <dt className={styles.bandLabel}>Participations</dt>
            <CountUp as="dd" className={`${styles.bandNum} ${styles.bandNumMint}`} value={summary.participants} format={formatNumber} />
          </div>
          <div>
            <dt className={styles.bandLabel}>Objectifs atteints</dt>
            <CountUp as="dd" className={styles.bandNum} value={summary.completed} format={formatNumber} />
          </div>
        </dl>
      </Reveal>

      {/* toolbar */}
      <Reveal as="div" delay={80} className={styles.toolbar}>
        <Tabs items={tabs} value={tab} onChange={setTab} ariaLabel="Catégories d’objectifs" />
        <button type="button" className={styles.refresh} onClick={load} aria-label="Actualiser">
          <IconRefresh size={15} /> Actualiser
        </button>
      </Reveal>

      {!user && (
        <Panel className="pp-between" style={{ gap: 'var(--pp-s3)', flexWrap: 'wrap' }}>
          <span className="pp-muted" style={{ fontSize: 14 }}>
            Connectez-vous pour suivre vos contributions et réclamer les récompenses.
          </span>
          <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--sm">Connexion</Link>
        </Panel>
      )}

      {/* content */}
      {loading ? (
        <div className={styles.skelGrid}>
          {[0, 1, 2, 3].map((i) => (
            <Card key={i} className={styles.skelCard}>
              <div className={styles.shimmer} style={{ height: 22, width: '60%' }} />
              <div className={styles.shimmer} style={{ height: 12, width: '100%' }} />
              <div className={styles.shimmer} style={{ height: 12, width: '80%' }} />
              <div className={styles.shimmer} style={{ height: 12, width: '100%', marginTop: 24 }} />
              <div className={styles.shimmer} style={{ height: 44, width: '100%', marginTop: 24 }} />
            </Card>
          ))}
        </div>
      ) : error ? (
        <Panel className={styles.center}>
          <p className="pp-muted" style={{ margin: 0 }}>{error}</p>
          <Button variant="gold" onClick={load}>Réessayer</Button>
        </Panel>
      ) : !list || list.length === 0 ? (
        <Empty
          title={emptyState.title}
          action={
            tab === 'active' ? (
              <Link href="/play" className="pp-btn pp-btn--gold pp-btn--sm" style={{ marginTop: 'var(--pp-s3)' }}>
                Jouer en attendant
              </Link>
            ) : null
          }
        >
          {emptyState.body}
        </Empty>
      ) : (
        <div className={styles.goals}>
          <FeaturedGoal
            goal={list[0]}
            allowContribute={allowContribute}
            joined={userGoalIds.has(list[0].id)}
            onOpen={openGoal}
          />
          {list.length > 1 && (
            <div className={styles.ledger}>
              {list.slice(1).map((goal, i) => (
                <GoalRow
                  key={goal.id}
                  goal={goal}
                  index={i + 2}
                  joined={userGoalIds.has(goal.id)}
                  onOpen={openGoal}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* detail / contribute modal */}
      <Modal open={!!selected} onClose={closeGoal} title={selected?.title}>
        {selected && (
          <>
            <p className={styles.modalDesc}>{selected.description}</p>

            <Progress goal={selected} />

            <div className={styles.modalGrid}>
              <StatTile label="Cible" value={formatFCFA(selected.targetAmount)} tone="gold" />
              <StatTile label="Atteint" value={formatFCFA(selected.currentAmount)} tone="mint" />
              <StatTile label="Participants" value={formatNumber(selected.participantCount)} tone="plain" />
              <StatTile
                label={selected.status === 'completed' ? 'Statut' : 'Temps restant'}
                value={selected.status === 'completed' ? 'Terminé' : selTime?.text}
                tone="plain"
              />
            </div>

            <div className={styles.playNote} style={{ marginTop: 'var(--pp-s4)' }}>
              <span className="pp-row pp-gap-2" style={{ color: 'var(--pp-gold)' }}>
                {selReward && <selReward.Icon size={16} />}
                <b className="pp-mono">{selReward?.label}</b>
              </span>
              <span>Récompense distribuée à chaque participant lorsque la cagnotte est remplie.</span>
              {(selected.minBetAmount > 0 || selected.maxBetAmount) && (
                <span className={styles.limits} style={{ marginTop: 4 }}>
                  {selected.minBetAmount > 0 && <span>Mise min : {formatFCFA(selected.minBetAmount)}</span>}
                  {selected.maxBetAmount && <span>Mise max : {formatFCFA(selected.maxBetAmount)}</span>}
                </span>
              )}
            </div>

            {selected.userContribution > 0 && (
              <span className={styles.joined} style={{ marginTop: 'var(--pp-s3)' }}>
                <IconCheck size={14} /> Votre contribution : {formatFCFA(selected.userContribution)}
              </span>
            )}

            {allowContribute && selected.status !== 'completed' && (
              <div style={{ marginTop: 'var(--pp-s4)' }}>
                {user ? (
                  <>
                    <div className={styles.contribRow}>
                      <Input
                        label="Votre contribution (FCFA)"
                        type="number"
                        inputMode="numeric"
                        min={selected.minBetAmount || 0}
                        max={selected.maxBetAmount || undefined}
                        step="100"
                        placeholder={selected.minBetAmount ? String(selected.minBetAmount) : 'Montant'}
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                      />
                    </div>
                    <Button variant="gold" block loading={submitting} onClick={submitContribution} style={{ marginTop: 10 }}>
                      Contribuer {parseFloat(amount) > 0 ? `· ${formatFCFA(parseFloat(amount))}` : ''}
                    </Button>
                    <div className={styles.playNote}>
                      Le montant est débité de votre solde et va directement dans la cagnotte partagée. La progression
                      affichée est recalculée depuis le registre des contributions — jamais estimée.
                    </div>
                  </>
                ) : (
                  <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--block">
                    Se connecter pour contribuer
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </Modal>
    </main>
  );
}
