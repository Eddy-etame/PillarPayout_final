'use client';
// Admin · Tournois & Objectifs — the creation surface behind /tournaments and
// /community. Everything here writes through /api/admin/events, which is
// Bearer-gated to profiles.role === 'admin' and uses the service-role client.
//
// Nothing on this screen moves money. A tournament's guaranteed cagnotte is a
// promise Eddy books; entry fees are debited by /api/tournaments/join through
// adjust_balance(). A goal's progress only ever comes from the contributions
// ledger. So the console can create the event — it can never credit an account.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatFCFA, formatNumber } from '@/lib/format';
import { Panel, Button, Badge, Input, Select, Spinner, useToast } from '@/components/ui';
import s from './admin.module.css';

const TYPES = [
  { value: 'regular', label: 'Régulier' },
  { value: 'weekly', label: 'Hebdomadaire' },
];

const T_STATUS = [
  { value: 'registration', label: 'Inscriptions ouvertes' },
  { value: 'active', label: 'En cours' },
  { value: 'completed', label: 'Terminé' },
  { value: 'cancelled', label: 'Annulé' },
];

const T_STATUS_LABEL = Object.fromEntries(T_STATUS.map((o) => [o.value, o.label]));
const T_STATUS_TONE = {
  registration: 'gold',
  active: 'mint',
  completed: 'default',
  cancelled: 'crash',
};

const G_STATUS = [
  { value: 'active', label: 'Actif' },
  { value: 'completed', label: 'Atteint' },
  { value: 'failed', label: 'Échoué' },
];
const G_STATUS_LABEL = Object.fromEntries(G_STATUS.map((o) => [o.value, o.label]));
const G_STATUS_TONE = { active: 'mint', completed: 'gold', failed: 'crash' };

const REWARDS = [
  { value: 'cash_reward', label: 'Cash (FCFA)' },
  { value: 'free_bet', label: 'Pari gratuit (FCFA)' },
  { value: 'bonus_multiplier', label: 'Multiplicateur bonus (×)' },
  { value: 'special_feature', label: 'Fonction spéciale' },
];

// <input type="datetime-local"> wants "AAAA-MM-JJTHH:MM" in LOCAL time — an ISO
// string would silently shift the start of every tournament by the UTC offset.
function localInput(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const inHours = (h) => localInput(Date.now() + h * 3_600_000);

const fmtWhen = (iso) => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
};

// Reward value in the unit the chosen type actually uses.
function rewardText(type, value) {
  if (type === 'bonus_multiplier') return `${value}×`;
  if (type === 'special_feature') return 'Fonction spéciale';
  return formatFCFA(value);
}

export default function AdminEvents({ token }) {
  const toast = useToast();

  const [state, setState] = useState({ loading: true, error: '', tournaments: [], goals: [] });
  const [busy, setBusy] = useState(false);

  // ---- tournament form ----
  const [tName, setTName] = useState('');
  const [tDesc, setTDesc] = useState('');
  const [tType, setTType] = useState('regular');
  const [tFee, setTFee] = useState('500');
  const [tPool, setTPool] = useState('0');
  const [tRate, setTRate] = useState('100');
  const [tMax, setTMax] = useState('100');
  const [tStart, setTStart] = useState(() => inHours(1));
  const [tEnd, setTEnd] = useState(() => inHours(25));
  const [tStatus, setTStatus] = useState('registration');

  // ---- goal form ----
  const [gTitle, setGTitle] = useState('');
  const [gDesc, setGDesc] = useState('');
  const [gTarget, setGTarget] = useState('100000');
  const [gRewardType, setGRewardType] = useState('cash_reward');
  const [gRewardValue, setGRewardValue] = useState('5000');
  const [gMin, setGMin] = useState('0');
  const [gMax, setGMax] = useState('');
  const [gEnd, setGEnd] = useState(() => inHours(72));

  const load = useCallback(async () => {
    if (!token) {
      setState({ loading: false, error: 'Session absente.', tournaments: [], goals: [] });
      return;
    }
    try {
      const res = await fetch('/api/admin/events', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.ok === false) {
        setState({ loading: false, error: json.error || 'Chargement impossible.', tournaments: [], goals: [] });
        return;
      }
      setState({
        loading: false,
        error: '',
        tournaments: json.tournaments || [],
        goals: json.goals || [],
        tournamentsReady: json.tournamentsReady !== false,
        goalsReady: json.goalsReady !== false,
      });
    } catch {
      setState({ loading: false, error: 'Erreur réseau.', tournaments: [], goals: [] });
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const run = useCallback(
    async (action, payload, okFallback) => {
      setBusy(true);
      try {
        const res = await fetch('/api/admin/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action, ...payload }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          toast.success(json.message || okFallback || 'Fait.');
          await load();
          return true;
        }
        toast.error(json.error || "L'action a échoué.");
        return false;
      } catch {
        toast.error('Erreur réseau.');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [token, toast, load]
  );

  // Live preview of what a player will read on /tournaments before it exists.
  const poolPreview = useMemo(() => {
    const seed = Number(tPool) || 0;
    const fee = Number(tFee) || 0;
    const rate = (Number(tRate) || 0) / 100;
    const players = Number(tMax) || 0;
    return { seed, max: seed + fee * rate * players };
  }, [tPool, tFee, tRate, tMax]);

  const createTournament = async () => {
    const ok = await run(
      'create_tournament',
      {
        name: tName.trim(),
        description: tDesc.trim(),
        type: tType,
        entryFee: Number(tFee),
        prizePool: Number(tPool),
        prizePoolRate: Number(tRate),
        maxPlayers: Number(tMax),
        startsAt: tStart,
        endsAt: tEnd,
        status: tStatus,
      },
      'Tournoi créé.'
    );
    if (ok) {
      setTName('');
      setTDesc('');
    }
  };

  const createGoal = async () => {
    const ok = await run(
      'create_goal',
      {
        title: gTitle.trim(),
        description: gDesc.trim(),
        targetAmount: Number(gTarget),
        rewardType: gRewardType,
        rewardValue: Number(gRewardValue),
        minBetAmount: Number(gMin) || 0,
        maxBetAmount: gMax === '' ? null : Number(gMax),
        endsAt: gEnd,
      },
      'Objectif créé.'
    );
    if (ok) {
      setGTitle('');
      setGDesc('');
    }
  };

  const tValid =
    tName.trim().length > 1 &&
    Number(tFee) >= 0 &&
    Number(tPool) >= 0 &&
    Number(tMax) >= 2 &&
    !!tStart &&
    !!tEnd &&
    new Date(tEnd) > new Date(tStart);

  const gValid =
    gTitle.trim().length > 1 && Number(gTarget) > 0 && Number(gRewardValue) > 0 && !!gEnd;

  if (state.loading) {
    return (
      <Panel>
        <div className="pp-center pp-stack pp-gap-3" style={{ padding: 'var(--pp-s6)' }}>
          <Spinner />
          <span className="pp-muted">Chargement des tournois et objectifs…</span>
        </div>
      </Panel>
    );
  }

  return (
    <div className="pp-stack pp-gap-6">
      {state.error && (
        <Panel>
          <div className={s.empty} style={{ padding: 'var(--pp-s5)' }}>{state.error}</div>
        </Panel>
      )}

      {/* ================================================ CREATE A TOURNAMENT */}
      <Panel>
        <div className={s.sectionTitle}>
          Créer un tournoi <small>apparaît immédiatement sur /tournaments</small>
          {state.tournamentsReady === false && <Badge tone="crash" dot>TABLE ABSENTE</Badge>}
        </div>

        <div className={s.eventForm}>
          <Input label="Nom" placeholder="Le Sommet du samedi" value={tName} onChange={(e) => setTName(e.target.value)} />
          <Select label="Type" options={TYPES} value={tType} onChange={(e) => setTType(e.target.value)} />
          <Input
            label="Frais d'inscription (FCFA)"
            type="number" min="0" step="50" inputMode="numeric"
            value={tFee} onChange={(e) => setTFee(e.target.value)}
            hint="0 = entrée gratuite"
          />
          <Input
            label="Cagnotte garantie (FCFA)"
            type="number" min="0" step="500" inputMode="numeric"
            value={tPool} onChange={(e) => setTPool(e.target.value)}
            hint="ce que vous mettez vous-même"
          />
          <Input
            label="Part des frais reversée (%)"
            type="number" min="0" max="100" step="5" inputMode="numeric"
            value={tRate} onChange={(e) => setTRate(e.target.value)}
          />
          <Input
            label="Joueurs max"
            type="number" min="2" step="1" inputMode="numeric"
            value={tMax} onChange={(e) => setTMax(e.target.value)}
          />
          <Input label="Début" type="datetime-local" value={tStart} onChange={(e) => setTStart(e.target.value)} />
          <Input label="Fin" type="datetime-local" value={tEnd} onChange={(e) => setTEnd(e.target.value)} />
          <Select label="Statut" options={T_STATUS} value={tStatus} onChange={(e) => setTStatus(e.target.value)} />
          <Input label="Description (option)" placeholder="Le meilleur score du samedi soir." value={tDesc} onChange={(e) => setTDesc(e.target.value)} />
          <Button variant="gold" className={s.eventSubmit} disabled={busy || !tValid} onClick={createTournament}>
            Créer le tournoi
          </Button>
        </div>

        <p className="pp-dim" style={{ fontSize: 12, marginTop: 12, lineHeight: 1.55 }}>
          La cagnotte affichée démarre à <b className="pp-mono">{formatFCFA(poolPreview.seed)}</b> et monte à chaque
          inscription payante, jusqu'à <b className="pp-mono">{formatFCFA(poolPreview.max)}</b> si les{' '}
          {formatNumber(Number(tMax) || 0)} places partent. Les frais sont débités par le serveur via{' '}
          <code>adjust_balance()</code> — la console n'écrit jamais un solde.
        </p>
      </Panel>

      {/* ============================================== MANAGE THE TOURNAMENTS */}
      <Panel>
        <div className={s.sectionTitle}>
          Tournois <small>{formatNumber(state.tournaments.length)} au total</small>
        </div>
        {state.tournaments.length > 0 ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Tournoi</th><th>Statut</th><th>Frais</th><th>Cagnotte</th>
                  <th>Joueurs</th><th>Début</th><th>Fin</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.tournaments.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <span className={s.playerCell}>{t.name}</span>
                      {t.isWeekly && <em className="pp-dim" style={{ marginLeft: 8, fontSize: 11 }}>hebdo</em>}
                    </td>
                    <td>
                      <Badge tone={T_STATUS_TONE[t.status] || 'default'} dot>
                        {T_STATUS_LABEL[t.status] || t.status}
                      </Badge>
                    </td>
                    <td className={s.num}>{t.entryFee > 0 ? formatFCFA(t.entryFee) : 'Gratuit'}</td>
                    <td className={`${s.num} ${s.gold}`}>{formatFCFA(t.prizePool)}</td>
                    <td className={s.num}>
                      {formatNumber(t.participants)}
                      <em className="pp-dim">/{formatNumber(t.maxPlayers)}</em>
                    </td>
                    <td className="pp-muted">{fmtWhen(t.startTime)}</td>
                    <td className="pp-muted">{fmtWhen(t.endTime)}</td>
                    <td>
                      <div className="pp-row pp-gap-2" style={{ flexWrap: 'wrap' }}>
                        {t.status === 'registration' && (
                          <Button size="sm" variant="ghost" disabled={busy}
                            onClick={() => run('update_tournament', { id: t.id, status: 'active' }, 'Tournoi lancé.')}>
                            Lancer
                          </Button>
                        )}
                        {t.status === 'active' && (
                          <Button size="sm" variant="ghost" disabled={busy}
                            onClick={() => run('update_tournament', { id: t.id, status: 'completed' }, 'Tournoi clôturé.')}>
                            Clôturer
                          </Button>
                        )}
                        {(t.status === 'registration' || t.status === 'active') && (
                          <Button size="sm" variant="ghost" disabled={busy}
                            onClick={() => run('update_tournament', { id: t.id, status: 'cancelled' }, 'Tournoi annulé.')}>
                            Annuler
                          </Button>
                        )}
                        {t.participants === 0 && (
                          <Button size="sm" variant="ghost" disabled={busy}
                            onClick={() => run('delete_tournament', { id: t.id }, 'Tournoi supprimé.')}>
                            Supprimer
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={s.empty}>
            Aucun tournoi n'existe encore. Créez le premier ci-dessus — il apparaîtra sur /tournaments à la seconde
            où vous validez.
          </div>
        )}
      </Panel>

      {/* ============================================ CREATE A COMMUNITY GOAL */}
      <Panel>
        <div className={s.sectionTitle}>
          Créer un objectif communautaire <small>apparaît immédiatement sur /community</small>
          {state.goalsReady === false && <Badge tone="crash" dot>TABLE ABSENTE</Badge>}
        </div>

        <div className={s.eventForm}>
          <Input label="Titre" placeholder="La Tour de Yaoundé" value={gTitle} onChange={(e) => setGTitle(e.target.value)} />
          <Input
            label="Cible (FCFA)"
            type="number" min="1" step="1000" inputMode="numeric"
            value={gTarget} onChange={(e) => setGTarget(e.target.value)}
          />
          <Select label="Type de récompense" options={REWARDS} value={gRewardType} onChange={(e) => setGRewardType(e.target.value)} />
          <Input
            label={gRewardType === 'bonus_multiplier' ? 'Récompense (×)' : 'Récompense (FCFA)'}
            type="number" min="0" step={gRewardType === 'bonus_multiplier' ? '0.1' : '500'} inputMode="numeric"
            value={gRewardValue} onChange={(e) => setGRewardValue(e.target.value)}
          />
          <Input
            label="Contribution min (FCFA)"
            type="number" min="0" step="100" inputMode="numeric"
            value={gMin} onChange={(e) => setGMin(e.target.value)}
            hint="0 = pas de minimum"
          />
          <Input
            label="Contribution max (FCFA)"
            type="number" min="0" step="500" inputMode="numeric"
            placeholder="illimitée"
            value={gMax} onChange={(e) => setGMax(e.target.value)}
          />
          <Input label="Date limite" type="datetime-local" value={gEnd} onChange={(e) => setGEnd(e.target.value)} />
          <Input label="Description (option)" placeholder="On remplit la cagnotte ensemble." value={gDesc} onChange={(e) => setGDesc(e.target.value)} />
          <Button variant="gold" className={s.eventSubmit} disabled={busy || !gValid} onClick={createGoal}>
            Créer l'objectif
          </Button>
        </div>

        <p className="pp-dim" style={{ fontSize: 12, marginTop: 12, lineHeight: 1.55 }}>
          La progression part de <b className="pp-mono">0 FCFA</b> et ne bouge que par des contributions réelles,
          débitées via <code>adjust_balance()</code> puis recalculées depuis le registre. L'objectif passe à «&nbsp;atteint&nbsp;»
          tout seul quand la cible est franchie.
        </p>
      </Panel>

      {/* ========================================== MANAGE THE COMMUNITY GOALS */}
      <Panel>
        <div className={s.sectionTitle}>
          Objectifs communautaires <small>{formatNumber(state.goals.length)} au total</small>
        </div>
        {state.goals.length > 0 ? (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Objectif</th><th>Statut</th><th>Progression</th><th>Récompense</th>
                  <th>Contributeurs</th><th>Échéance</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {state.goals.map((gl) => {
                  const pct = gl.targetAmount > 0
                    ? Math.min(100, Math.round((gl.currentAmount / gl.targetAmount) * 100))
                    : 0;
                  return (
                    <tr key={gl.id}>
                      <td><span className={s.playerCell}>{gl.title}</span></td>
                      <td>
                        <Badge tone={G_STATUS_TONE[gl.status] || 'default'} dot>
                          {G_STATUS_LABEL[gl.status] || gl.status}
                        </Badge>
                      </td>
                      <td className={s.num}>
                        <b className={s.mint}>{formatFCFA(gl.currentAmount)}</b>
                        <em className="pp-dim"> / {formatFCFA(gl.targetAmount)} · {pct}%</em>
                      </td>
                      <td className={`${s.num} ${s.gold}`}>{rewardText(gl.rewardType, gl.rewardValue)}</td>
                      <td className={s.num}>
                        {formatNumber(gl.contributors)}
                        <em className="pp-dim"> · {formatNumber(gl.contributions)} contrib.</em>
                      </td>
                      <td className="pp-muted">{fmtWhen(gl.endTime)}</td>
                      <td>
                        <div className="pp-row pp-gap-2" style={{ flexWrap: 'wrap' }}>
                          {gl.status === 'active' && (
                            <Button size="sm" variant="ghost" disabled={busy}
                              onClick={() => run('update_goal', { id: gl.id, status: 'completed' }, 'Objectif marqué atteint.')}>
                              Marquer atteint
                            </Button>
                          )}
                          {gl.status === 'active' && (
                            <Button size="sm" variant="ghost" disabled={busy}
                              onClick={() => run('update_goal', { id: gl.id, status: 'failed' }, 'Objectif clôturé.')}>
                              Clôturer
                            </Button>
                          )}
                          {gl.contributions === 0 && (
                            <Button size="sm" variant="ghost" disabled={busy}
                              onClick={() => run('delete_goal', { id: gl.id }, 'Objectif supprimé.')}>
                              Supprimer
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={s.empty}>
            Aucun objectif communautaire pour l'instant. Le premier que vous créez devient la cagnotte partagée que
            /community affiche.
          </div>
        )}
      </Panel>
    </div>
  );
}
