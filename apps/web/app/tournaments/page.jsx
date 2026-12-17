'use client';
// Tournois — AURUM rebuild of the legacy TournamentPage + WeeklyTournamentInterface.
// Preserves: stats strip, tournament cards (entry fee / prize pool / players /
// live countdown / Join), regular + weekly filter, "Mes tournois" history,
// global leaderboard with rank medals + current-user highlight, auth-gated join.
// Public data (tournaments + participants) is read directly via the RLS-public
// Supabase client. Joining goes through /api/tournaments/join so the entry fee
// only ever moves through the server-side adjust_balance() RPC.
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { formatFCFA, formatNumber } from '@/lib/format';
import { Card, Tabs, Badge, StatTile, Button, Spinner, useToast } from '@/components/ui';
import { Reveal, CountUp, BarFill, ScrollProgress } from '@/components/motion/Reveal';
import styles from './tournaments.module.css';

const TABS = [
  { value: 'active', label: 'Tournois' },
  { value: 'mine', label: 'Mes tournois' },
  { value: 'leaderboard', label: 'Classement' },
];
const FILTERS = [
  { value: 'all', label: 'Tous' },
  { value: 'regular', label: 'Réguliers' },
  { value: 'weekly', label: 'Hebdo' },
];

const STATUS = {
  registration: { tone: 'gold', label: 'Inscriptions' },
  active: { tone: 'mint', label: 'En cours' },
  completed: { tone: 'default', label: 'Terminé' },
  cancelled: { tone: 'crash', label: 'Annulé' },
};

const JOIN_ERRORS = {
  unauthorized: 'Ta session a expiré. Reconnecte-toi.',
  not_found: 'Tournoi introuvable.',
  registration_closed: 'Les inscriptions sont fermées.',
  tournament_full: 'Ce tournoi est complet.',
  insufficient_funds: 'Solde insuffisant pour les frais d’inscription.',
};

const num = (v) => Number(v) || 0;

function formatDuration(ms) {
  if (ms <= 0) return 'Maintenant';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}j ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  return `${m}m ${sec.toString().padStart(2, '0')}s`;
}

export default function TournamentsPage() {
  const { user, profile, loading: authLoading } = useAuth();
  const toast = useToast();

  const [tab, setTab] = useState('active');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [tournaments, setTournaments] = useState([]);
  const [participants, setParticipants] = useState([]); // all, for counts + leaderboard
  const [mine, setMine] = useState([]); // my participations (with embedded tournament)
  const [stats, setStats] = useState(null);
  const [joiningId, setJoiningId] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  // Live clock for countdowns (1 Hz — cheap, and paused when nothing is ticking).
  useEffect(() => {
    if (tab !== 'active') return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [tab]);

  const loadPublic = useCallback(async () => {
    const sb = getSupabase();
    if (!sb) {
      setTournaments([]);
      setParticipants([]);
      setStats({ totalTournaments: 0, completed: 0, prizes: 0, avg: 0 });
      setLoading(false);
      return;
    }
    setLoading(true);
    const [openRes, partsRes, allRes] = await Promise.all([
      sb
        .from('tournaments')
        .select('*')
        .in('status', ['registration', 'active'])
        .order('start_time', { ascending: true }),
      sb
        .from('tournament_participants')
        .select('tournament_id,user_id,username,total_bets,total_wagered,total_won,biggest_win,score'),
      sb.from('tournaments').select('status,total_prize_pool'),
    ]);

    setTournaments(openRes.data || []);
    setParticipants(partsRes.data || []);

    const all = allRes.data || [];
    const totalTournaments = all.length;
    const completedList = all.filter((t) => t.status === 'completed');
    const completed = completedList.length;
    // "Distribué" means DISTRIBUTED. Summing every pool — including the
    // guaranteed cagnotte of a tournament that has not started — printed a
    // seven-figure "distribué en cagnottes" before a single franc had been
    // paid out. Only finished tournaments count toward that number; money
    // still on the table is reported separately, as money still on the table.
    const prizes = completedList.reduce((s, t) => s + num(t.total_prize_pool), 0);
    const atStake = all
      .filter((t) => t.status === 'registration' || t.status === 'active')
      .reduce((s, t) => s + num(t.total_prize_pool), 0);
    const totalParts = (partsRes.data || []).length;
    setStats({
      totalTournaments,
      completed,
      prizes,
      atStake,
      avg: totalTournaments ? totalParts / totalTournaments : 0,
    });
    setLoading(false);
  }, []);

  const loadMine = useCallback(async () => {
    const sb = getSupabase();
    if (!sb || !user) {
      setMine([]);
      return;
    }
    const { data } = await sb
      .from('tournament_participants')
      .select('*, tournaments(name,status,end_time,is_weekly)')
      .eq('user_id', user.id)
      .order('joined_at', { ascending: false });
    setMine(data || []);
  }, [user]);

  useEffect(() => {
    loadPublic();
  }, [loadPublic]);

  useEffect(() => {
    loadMine();
  }, [loadMine]);

  // --- Derived ------------------------------------------------------------
  const counts = useMemo(() => {
    const m = new Map();
    for (const p of participants) m.set(p.tournament_id, (m.get(p.tournament_id) || 0) + 1);
    return m;
  }, [participants]);

  const joinedIds = useMemo(() => {
    const set = new Set();
    if (user) for (const p of participants) if (p.user_id === user.id) set.add(p.tournament_id);
    return set;
  }, [participants, user]);

  const visibleTournaments = useMemo(() => {
    if (filter === 'regular') return tournaments.filter((t) => !t.is_weekly);
    if (filter === 'weekly') return tournaments.filter((t) => t.is_weekly);
    return tournaments;
  }, [tournaments, filter]);

  const leaderboard = useMemo(() => {
    const map = new Map();
    for (const p of participants) {
      const key = p.username || '—';
      const e = map.get(key) || {
        username: key,
        score: 0,
        totalBets: 0,
        totalWagered: 0,
        totalWon: 0,
        biggestWin: 0,
      };
      e.score += num(p.score);
      e.totalBets += num(p.total_bets);
      e.totalWagered += num(p.total_wagered);
      e.totalWon += num(p.total_won);
      e.biggestWin = Math.max(e.biggestWin, num(p.biggest_win));
      map.set(key, e);
    }
    // Everyone actually enrolled is listed, including at score 0 — a player who
    // has just paid to enter must be able to find themselves. Filtering them
    // out made the board read "empty" to the very people who had joined.
    return [...map.values()]
      .sort((a, b) => b.score - a.score || b.totalWon - a.totalWon || a.username.localeCompare(b.username))
      .map((e, i) => ({ ...e, rank: i + 1 }));
  }, [participants]);

  const myPosition = useMemo(() => {
    if (!profile?.username) return null;
    const found = leaderboard.find((e) => e.username === profile.username);
    return found ? found.rank : null;
  }, [leaderboard, profile]);

  // --- Join ---------------------------------------------------------------
  const join = async (t) => {
    if (!user) {
      toast.error('Connecte-toi pour rejoindre un tournoi.');
      return;
    }
    setJoiningId(t.id);
    try {
      const sb = getSupabase();
      const { data: { session } = {} } = (await sb?.auth.getSession()) || {};
      const res = await fetch('/api/tournaments/join', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token || ''}`,
        },
        body: JSON.stringify({ tournamentId: t.id }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        toast.success('Tournoi rejoint. Bonne chance !');
      } else if (data.error === 'already_joined') {
        toast.info('Tu as déjà rejoint ce tournoi.');
      } else {
        toast.error(JOIN_ERRORS[data.error] || 'Impossible de rejoindre le tournoi.');
        return;
      }
      await Promise.all([loadPublic(), loadMine()]);
    } catch {
      toast.error('Erreur réseau. Réessaie.');
    } finally {
      setJoiningId(null);
    }
  };

  // --- Render helpers -----------------------------------------------------
  // Editorial ledger row — oversized index + name on the left, monumental prize
  // numeral + CTA on the right. Deliberately NOT an identical card in a grid.
  const renderRow = (t, i) => {
    const count = counts.get(t.id) || 0;
    const full = count >= num(t.max_players) && num(t.max_players) > 0;
    const joined = joinedIds.has(t.id);
    const st = STATUS[t.status] || STATUS.registration;
    const free = num(t.entry_fee) <= 0;
    const live = t.status === 'active';

    const target = live ? t.end_time : t.start_time;
    const label = live ? 'Se termine dans' : 'Débute dans';
    const remaining = new Date(target).getTime() - now;
    const urgent = remaining > 0 && remaining < 60 * 60 * 1000;
    const fillPct = num(t.max_players) > 0 ? Math.min(100, Math.round((count / num(t.max_players)) * 100)) : 0;

    let btnLabel = 'Inscriptions fermées';
    if (joined) btnLabel = 'Déjà inscrit ✓';
    else if (t.status === 'registration') btnLabel = free ? 'Rejoindre' : `Rejoindre · ${formatFCFA(t.entry_fee)}`;

    return (
      <Reveal
        as="article"
        key={t.id}
        delay={Math.min(i * 65, 420)}
        className={`${styles.row} ${live ? styles.rowLive : ''}`.trim()}
      >
        <div className={styles.rowIndex} aria-hidden="true">
          {String(i + 1).padStart(2, '0')}
        </div>

        <div className={styles.rowMain}>
          <div className={styles.rowTags}>
            {live && <span className={styles.liveTag}><span className={styles.liveDot} />En direct</span>}
            {t.is_weekly && <Badge tone="gold">Hebdo</Badge>}
            {!live && (
              <Badge tone={st.tone} dot>
                {st.label}
              </Badge>
            )}
            {free && <span className={styles.freeTag}>Entrée gratuite</span>}
          </div>

          <h3 className={styles.rowTitle}>{t.name}</h3>
          {t.description && <p className={styles.rowDesc}>{t.description}</p>}

          <div className={styles.rowMeta}>
            <span className={styles.metaCell}>
              <i className={styles.metaKey}>Frais</i>
              <b className={`${styles.metaVal} pp-mono`}>{free ? 'Gratuit' : formatFCFA(t.entry_fee)}</b>
            </span>
            <span className={styles.metaCell}>
              <i className={styles.metaKey}>Joueurs</i>
              <b className={`${styles.metaVal} pp-mono`}>
                {formatNumber(count)}
                <em className={styles.metaCap}>/{formatNumber(t.max_players)}</em>
              </b>
              <BarFill
                value={fillPct}
                trackClass={styles.fillTrack}
                fillClass={styles.fillBar}
                aria-hidden="true"
              />
            </span>
            <span className={styles.metaCell}>
              <i className={styles.metaKey}>{label}</i>
              <b className={`${styles.metaVal} ${styles.cd} ${urgent ? styles.urgent : ''} pp-mono`.trim()}>
                {formatDuration(remaining)}
              </b>
            </span>
          </div>
        </div>

        <div className={styles.rowAside}>
          <span className={styles.prizeLabel}>Cagnotte</span>
          <CountUp className={`${styles.prizeValue} pp-mono`} value={t.total_prize_pool} format={formatNumber} />
          <span className={styles.prizeUnit}>FCFA</span>
          <Button
            variant={joined ? 'mint' : 'gold'}
            block
            className={styles.rowBtn}
            loading={joiningId === t.id}
            disabled={joined || full || t.status !== 'registration'}
            onClick={() => join(t)}
          >
            {full && !joined && t.status === 'registration' ? 'Complet' : btnLabel}
          </Button>
        </div>
      </Reveal>
    );
  };

  // --- Tab panels ---------------------------------------------------------
  const activePanel = (
    <>
      <div className={styles.controls}>
        <div className={styles.filters} role="group" aria-label="Filtrer les tournois">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              className={`${styles.filterBtn} ${filter === f.value ? styles.on : ''}`.trim()}
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
        {/* Shown only when there is something to count: with none open, the
            list below already says so once — a "0 ouverts" pill said it again. */}
        {visibleTournaments.length > 0 && (
          <Badge tone="mint" dot>
            {formatNumber(visibleTournaments.length)} {visibleTournaments.length > 1 ? 'ouverts' : 'ouvert'}
          </Badge>
        )}
      </div>

      {loading ? (
        <div className={styles.loading}>
          <Spinner /> Chargement des tournois…
        </div>
      ) : visibleTournaments.length > 0 ? (
        <div className={styles.list}>{visibleTournaments.map(renderRow)}</div>
      ) : (
        // Honest: no tournament is open, and we do not promise a schedule we
        // have not built yet. Inviting: the tower is playable right now.
        <div className={styles.empty}>
          <span className={styles.emptyMark} aria-hidden="true">
            🏆
          </span>
          <p>
            {tournaments.length > 0
              ? 'Aucun tournoi ouvert dans cette catégorie.'
              : 'Aucun tournoi ouvert — pour l’instant.'}
          </p>
          <p className={styles.emptySub}>
            {tournaments.length > 0
              ? 'Change de filtre pour voir les autres tournois ouverts.'
              : 'Le premier s’affichera ici dès son ouverture, avec sa cagnotte, son compte à rebours et le nombre de places réellement prises. En attendant, la tour est ouverte.'}
          </p>
          {tournaments.length === 0 && (
            <Link href="/play" className="pp-btn pp-btn--gold pp-btn--sm" style={{ marginTop: 'var(--pp-s3)' }}>
              Jouer maintenant
            </Link>
          )}
        </div>
      )}
    </>
  );

  const minePanel = !user ? (
    <div className={styles.gate}>
      <span className={styles.emptyMark} aria-hidden="true">
        🔒
      </span>
      <p className={styles.gateTitle}>Connecte-toi pour voir tes tournois</p>
      <p className={styles.gateText}>Suis ton rang, ton score et tes gains dans chaque tournoi que tu rejoins.</p>
      <Link href="/auth" className="pp-btn pp-btn--gold">
        Connexion
      </Link>
    </div>
  ) : mine.length > 0 ? (
    <div className={styles.mineList}>
      {mine.map((p, idx) => {
        const t = p.tournaments || {};
        const st = STATUS[t.status] || STATUS.active;
        return (
          <Reveal key={p.id} delay={Math.min(idx * 60, 360)}>
          <Card className={styles.mineRow}>
            <div className={styles.mineHead}>
              <span className={styles.mineName}>{t.name || 'Tournoi'}</span>
              <div className={styles.tags}>
                {t.is_weekly && <Badge tone="gold">Hebdo</Badge>}
                <Badge tone={st.tone} dot>
                  {st.label}
                </Badge>
              </div>
            </div>
            <div className={styles.mineStats}>
              <StatTile label="Score" value={<span className="pp-mono">{formatNumber(p.score)}</span>} tone="mint" />
              <StatTile label="Paris" value={<span className="pp-mono">{formatNumber(p.total_bets)}</span>} tone="plain" />
              <StatTile label="Misé" value={<span className="pp-mono">{formatFCFA(p.total_wagered)}</span>} tone="plain" />
              <StatTile label="Gains" value={<span className="pp-mono">{formatFCFA(p.total_won)}</span>} tone="gold" />
            </div>
          </Card>
          </Reveal>
        );
      })}
    </div>
  ) : (
    <div className={styles.empty}>
      <span className={styles.emptyMark} aria-hidden="true">
        🎯
      </span>
      <p>Tu n’as encore rejoint aucun tournoi.</p>
      <p className={styles.emptySub}>
        {tournaments.length > 0
          ? 'Il y en a un d’ouvert en ce moment — ton score, ton rang et tes gains s’afficheront ici dès l’inscription.'
          : 'Dès qu’un tournoi ouvre, il apparaît dans l’onglet Tournois. Ton score et ton rang se suivent ensuite ici.'}
      </p>
      {tournaments.length > 0 && (
        <button type="button" className="pp-btn pp-btn--gold pp-btn--sm" style={{ marginTop: 'var(--pp-s3)' }} onClick={() => setTab('active')}>
          Voir les tournois ouverts
        </button>
      )}
    </div>
  );

  const leaderboardPanel = (
    <>
      <div className={styles.lbHead}>
        <h2 className={styles.lbTitle}>Classement mondial</h2>
        {myPosition && (
          <Badge tone="gold" dot>
            Ta position · #{myPosition}
          </Badge>
        )}
      </div>
      {loading ? (
        <div className={styles.loading}>
          <Spinner /> Chargement du classement…
        </div>
      ) : leaderboard.length > 0 ? (
        <div className={styles.lb}>
          {leaderboard.slice(0, 50).map((e, idx) => {
            const isMe = profile?.username && e.username === profile.username;
            const medal = e.rank === 1 ? '🥇' : e.rank === 2 ? '🥈' : e.rank === 3 ? '🥉' : null;
            return (
              <Reveal as="div" key={e.username} delay={Math.min(idx * 35, 480)} className={`${styles.lbRow} ${isMe ? styles.me : ''}`.trim()}>
                {medal ? (
                  <span className={styles.medal} aria-label={`Rang ${e.rank}`}>
                    {medal}
                  </span>
                ) : (
                  <span className={styles.rank}>#{e.rank}</span>
                )}
                <div className={styles.lbWho}>
                  <div className={`${styles.lbName} ${isMe ? styles.me : ''}`.trim()}>
                    <span>{e.username}</span>
                    {isMe && <span className={styles.youTag}>TOI</span>}
                  </div>
                  <span className={styles.lbScore}>Score {formatNumber(e.score)}</span>
                </div>
                <div className={styles.lbFigures}>
                  <div className={styles.lbFig}>
                    <span className={styles.lbFigLabel}>Paris</span>
                    <span className={styles.lbFigValue}>{formatNumber(e.totalBets)}</span>
                  </div>
                  <div className={`${styles.lbFig} ${styles.lbFigWagered}`}>
                    <span className={styles.lbFigLabel}>Misé</span>
                    <span className={styles.lbFigValue}>{formatNumber(e.totalWagered)}</span>
                  </div>
                  <div className={styles.lbFig}>
                    <span className={styles.lbFigLabel}>Gains</span>
                    <span className={`${styles.lbFigValue} ${styles.win}`}>{formatNumber(e.totalWon)}</span>
                  </div>
                  <div className={`${styles.lbFig} ${styles.lbFigBest}`}>
                    <span className={styles.lbFigLabel}>Meilleur</span>
                    <span className={`${styles.lbFigValue} ${styles.gold}`}>{formatNumber(e.biggestWin)}</span>
                  </div>
                </div>
              </Reveal>
            );
          })}
        </div>
      ) : (
        <div className={styles.empty}>
          <span className={styles.emptyMark} aria-hidden="true">
            📈
          </span>
          <p>Le classement est vide — personne n’est encore inscrit.</p>
          <p className={styles.emptySub}>
            Chaque joueur qui rejoint un tournoi apparaît ici immédiatement, puis monte au fil de ses parties.
            La première ligne est encore libre.
          </p>
        </div>
      )}
    </>
  );

  return (
    <main className={`pp-container ${styles.page}`}>
      <ScrollProgress />
      <header className={styles.head}>
        <div className={styles.headLead}>
          <Reveal as="span" className="pp-eyebrow">Tournois · Compétition en temps réel</Reveal>
          <Reveal as="h1" variant="up" delay={70} className={styles.title}>
            Le sommet
            <br />
            se dispute <span className="pp-gold-text">ici</span>
          </Reveal>
          <Reveal as="p" delay={150} className={styles.lede}>
            Affronte la communauté, grimpe au classement et remporte la cagnotte. Tournois réguliers et hebdomadaires,
            entièrement vérifiables.
          </Reveal>
          <Reveal as="div" delay={230} className={styles.pills}>
            <Badge tone="gold">Cagnottes hebdomadaires</Badge>
            <Badge tone="mint">Compétition en direct</Badge>
            <Badge>Équitable &amp; vérifiable</Badge>
          </Reveal>
        </div>

        {/* A monumental "0 FCFA au total" under "DISTRIBUÉ EN CAGNOTTES" is the
            single most damaging number this page can print: it reads as a dead
            product, not a young one. Before the first cagnotte is paid, state
            the truth with a straight back instead of parading the zero. */}
        {stats && (
          <Reveal as="aside" variant="up" delay={120} className={styles.headStat} aria-label="Cagnottes des tournois">
            {stats.prizes > 0 ? (
              <>
                <span className={styles.headStatKey}>Distribué en cagnottes</span>
                <CountUp className={`${styles.headStatVal} pp-mono`} value={stats.prizes} duration={1500} format={formatNumber} />
                <span className={styles.headStatUnit}>FCFA au total</span>
              </>
            ) : stats.atStake > 0 ? (
              <>
                <span className={styles.headStatKey}>En jeu maintenant</span>
                <CountUp className={`${styles.headStatVal} pp-mono`} value={stats.atStake} duration={1500} format={formatNumber} />
                <span className={styles.headStatUnit}>
                  FCFA de cagnotte ouverte — rien n’a encore été distribué, le total payé s’affichera ici
                  au franc près.
                </span>
              </>
            ) : (
              <>
                <span className={styles.headStatKey}>Cagnottes</span>
                <span className={`${styles.headStatVal} ${styles.headStatWord} pp-mono`}>Saison 01</span>
                <span className={styles.headStatUnit}>
                  Le premier tournoi n’a pas encore été disputé — le montant distribué s’affichera ici,
                  au franc près.
                </span>
              </>
            )}
          </Reveal>
        )}
      </header>

      {/* Four zeros in a row say "abandoned". One honest sentence says "new". */}
      {stats && stats.totalTournaments > 0 ? (
        <Reveal as="div" variant="stagger" className={styles.stats}>
          <div className={styles.stat} style={{ '--i': 0 }}>
            <CountUp className={`${styles.statVal} pp-mono`} value={stats.totalTournaments} format={formatNumber} />
            <span className={styles.statKey}>Tournois</span>
          </div>
          <div className={styles.stat} style={{ '--i': 1 }}>
            <CountUp className={`${styles.statVal} pp-mono`} value={stats.completed} format={formatNumber} />
            <span className={styles.statKey}>Terminés</span>
          </div>
          <div className={styles.stat} style={{ '--i': 2 }}>
            <CountUp className={`${styles.statVal} pp-mono`} value={Math.round(stats.avg)} format={formatNumber} />
            <span className={styles.statKey}>Moy. joueurs</span>
          </div>
          <div className={styles.stat} style={{ '--i': 3 }}>
            <CountUp className={`${styles.statVal} pp-mono`} value={visibleTournaments.length} format={formatNumber} />
            <span className={styles.statKey}>Ouverts maintenant</span>
          </div>
        </Reveal>
      ) : null}
      {/* Before the first tournament, the "Saison 01" panel above is the one
          place that says so. A second paragraph repeating "aucun tournoi n'a
          encore été disputé" made the page announce its emptiness four times. */}

      <Reveal as="div" delay={80}>
        <Tabs items={TABS} value={tab} onChange={setTab} full ariaLabel="Sections des tournois" />
      </Reveal>

      <div className={styles.panel}>
        {tab === 'active' && activePanel}
        {tab === 'mine' && (authLoading ? <div className={styles.loading}><Spinner /> …</div> : minePanel)}
        {tab === 'leaderboard' && leaderboardPanel}
      </div>
    </main>
  );
}
