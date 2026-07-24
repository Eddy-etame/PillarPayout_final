'use client';
// Responsible gaming — the counterweight to the game (LEGAL REQUIREMENT).
// Editorial, warm, unhurried. Players set their own limits (deposit / loss /
// session), a reality-check cadence, or step away entirely (self-exclusion).
// State of truth is /api/limits (RLS-scoped to the signed-in user); nothing here
// ever writes money. Renders every control even without a session (fresh state),
// so it degrades gracefully.
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase/client';
import { Button, Modal, Spinner, useToast } from '@/components/ui';
import { formatFCFA } from '@/lib/format';
import styles from './responsible.module.css';

const EXCLUSION_PERIODS = [
  { value: '24h', label: '24 heures' },
  { value: '7d', label: '7 jours' },
  { value: '30d', label: '30 jours' },
  { value: '6m', label: '6 mois' },
  { value: 'permanent', label: 'Toujours' },
];
const REALITY_INTERVALS = [30, 60];

// Digits only; '' stays empty (= no limit). Keeps inputs controlled + forgiving.
const digits = (s) => String(s ?? '').replace(/[^\d]/g, '');

function dateTimeFR(d) {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('fr-CM', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

export default function ResponsibleGaming() {
  const toast = useToast();

  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [excluding, setExcluding] = useState(false);

  const [deposit, setDeposit] = useState('');
  const [loss, setLoss] = useState('');
  const [session, setSession] = useState('');
  const [reality, setReality] = useState(null); // minutes | null (off)

  const [exclusion, setExclusion] = useState({ active: false, permanent: false, until: null });
  const [period, setPeriod] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  // --- Load current state ------------------------------------------------
  useEffect(() => {
    const sb = getSupabase();
    let alive = true;
    (async () => {
      const { data } = (await sb?.auth.getSession()) || {};
      const t = data?.session?.access_token || null;
      if (alive) setToken(t);
      if (!t) {
        if (alive) setLoading(false);
        return;
      }
      try {
        const res = await fetch('/api/limits', { headers: { Authorization: `Bearer ${t}` } });
        const body = await res.json();
        if (alive && res.ok && body?.ok) {
          setDeposit(body.limits.dailyDeposit != null ? String(body.limits.dailyDeposit) : '');
          setLoss(body.limits.dailyLoss != null ? String(body.limits.dailyLoss) : '');
          setSession(body.limits.sessionMinutes != null ? String(body.limits.sessionMinutes) : '');
          setReality(body.limits.realityCheckMinutes ?? null);
          setExclusion(body.selfExclusion || { active: false, permanent: false, until: null });
        }
      } catch {
        /* offline / no service — fall back to fresh state */
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const post = useCallback(
    async (payload) => {
      const res = await fetch('/api/limits', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      let body = null;
      try {
        body = await res.json();
      } catch {
        /* non-JSON */
      }
      if (!res.ok) throw new Error(body?.error || `Erreur ${res.status}`);
      return body;
    },
    [token]
  );

  const saveLimits = async () => {
    if (!token) {
      toast.error('Connectez-vous pour enregistrer vos limites.');
      return;
    }
    setSaving(true);
    try {
      await post({
        limits: {
          dailyDeposit: deposit === '' ? null : Number(deposit),
          dailyLoss: loss === '' ? null : Number(loss),
          sessionMinutes: session === '' ? null : Number(session),
          realityCheckMinutes: reality,
        },
      });
      toast.success('Vos limites sont enregistrées.');
    } catch (e) {
      toast.error(e.message || 'Enregistrement impossible.');
    } finally {
      setSaving(false);
    }
  };

  const confirmExclude = async () => {
    if (!period) return;
    if (!token) {
      toast.error('Connectez-vous pour vous auto-exclure.');
      setConfirmOpen(false);
      return;
    }
    setExcluding(true);
    try {
      const body = await post({ selfExclude: period });
      setExclusion(body.selfExclusion || { active: true, permanent: period === 'permanent', until: null });
      setConfirmOpen(false);
      toast.success('Auto-exclusion activée. Prenez soin de vous.');
    } catch (e) {
      toast.error(e.message || 'Action impossible.');
    } finally {
      setExcluding(false);
    }
  };

  const toggleReality = () => setReality((r) => (r == null ? REALITY_INTERVALS[0] : null));

  if (loading) {
    return (
      <div className={styles.loading}>
        <Spinner />
      </div>
    );
  }

  // --- Active exclusion: everything else is locked away ------------------
  if (exclusion.active) {
    const periodLabel =
      EXCLUSION_PERIODS.find((p) => p.value === period)?.label || '';
    return (
      <div className={styles.locked}>
        <span className={styles.lockedKicker}>Compte en pause</span>
        <h3 className={styles.lockedTitle}>
          {exclusion.permanent ? 'Auto-exclusion permanente.' : 'Vous avez fait une pause.'}
        </h3>
        <p className={styles.lockedText}>
          {exclusion.permanent ? (
            <>Votre compte est fermé au jeu de façon permanente. Les dépôts et les mises sont bloqués.</>
          ) : (
            <>
              Aucun dépôt ni aucune mise ne sont possibles jusqu’au{' '}
              <b>{dateTimeFR(exclusion.until)}</b>. Ce choix ne peut pas être levé avant cette date.
            </>
          )}
        </p>
        <p className={styles.lockedHelp}>
          Un accompagnement existe et il est gratuit.{' '}
          <Link href="/support" className={styles.inlineLink}>
            Parler à quelqu’un
          </Link>
          {periodLabel ? <span className={styles.srOnly}> ({periodLabel})</span> : null}
        </p>
      </div>
    );
  }

  return (
    <div className={styles.rg}>
      {/* Limits — three monumental figures across a ruled band */}
      <div className={styles.limits}>
        <div className={styles.limitsHead}>
          <span className={styles.kicker}>Vos limites</span>
          <p className={styles.lede}>
            Fixez un plafond. Nous le faisons respecter — même les soirs où l’envie dit le contraire.
          </p>
        </div>
        <div className={styles.band}>
          <LimitField
            index="I"
            label="Dépôt / jour"
            unit="FCFA"
            value={deposit}
            onChange={(v) => setDeposit(digits(v))}
            preview={deposit ? formatFCFA(deposit) : null}
          />
          <LimitField
            index="II"
            label="Perte / jour"
            unit="FCFA"
            value={loss}
            onChange={(v) => setLoss(digits(v))}
            preview={loss ? formatFCFA(loss) : null}
          />
          <LimitField
            index="III"
            label="Session"
            unit="min"
            value={session}
            onChange={(v) => setSession(digits(v))}
            preview={session ? `${session} minutes` : null}
          />
        </div>

        {/* Controls row — reality-check on the left, save on the right */}
        <div className={styles.controls}>
          <div className={styles.reality}>
            <button
              type="button"
              role="switch"
              aria-checked={reality != null}
              aria-label="Activer le rappel de réalité"
              className={`${styles.switch} ${reality != null ? styles.switchOn : ''}`}
              onClick={toggleReality}
            >
              <span className={styles.switchKnob} />
            </button>
            <div className={styles.realityText}>
              <span className={styles.realityTitle}>Rappel de réalité</span>
              {reality != null ? (
                <span className={styles.intervals} role="group" aria-label="Intervalle du rappel">
                  Toutes les
                  {REALITY_INTERVALS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`${styles.interval} ${reality === m ? styles.intervalOn : ''}`}
                      aria-pressed={reality === m}
                      onClick={() => setReality(m)}
                    >
                      {m} min
                    </button>
                  ))}
                </span>
              ) : (
                <span className={styles.realityHint}>Un point discret sur le temps et les mises passées.</span>
              )}
            </div>
          </div>

          <div className={styles.saveRow}>
            <span className={styles.saveNote}>Modifiable à tout moment. Une baisse s’applique aussitôt.</span>
            <Button variant="gold" onClick={saveLimits} loading={saving}>
              Enregistrer
            </Button>
          </div>
        </div>
      </div>

      {/* Self-exclusion — full-width, solemn */}
      <aside className={styles.pause}>
        <div className={styles.pauseCopy}>
          <span className={styles.kicker}>La pause</span>
          <h3 className={styles.pauseTitle}>Vous éloigner.</h3>
          <p className={styles.pauseText}>
            Verrouillez le jeu pour une durée choisie. Aucun dépôt, aucune mise — un choix qui ne peut pas être
            annulé avant son terme.
          </p>
        </div>
        <div className={styles.pauseAction}>
          <div className={styles.periods} role="group" aria-label="Durée de l’auto-exclusion">
            {EXCLUSION_PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                className={`${styles.period} ${period === p.value ? styles.periodOn : ''} ${
                  p.value === 'permanent' ? styles.periodForever : ''
                }`}
                aria-pressed={period === p.value}
                onClick={() => setPeriod(p.value)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={styles.pauseBtn}
            disabled={!period}
            onClick={() => setConfirmOpen(true)}
          >
            M’auto-exclure
          </button>
        </div>
      </aside>

      {/* 18+ / responsible pledge */}
      <div className={styles.pledge}>
        <span className={styles.age} aria-hidden="true">
          18+
        </span>
        <p className={styles.pledgeText}>
          Le jeu doit rester un plaisir. Il comporte un risque réel de dépendance et de perte d’argent — ne
          misez jamais plus que ce que vous pouvez perdre.{' '}
          <Link href="/legal#responsible" className={styles.inlineLink}>
            Jeu responsable
          </Link>{' '}
          ·{' '}
          <Link href="/support" className={styles.inlineLink}>
            Besoin d’aide ?
          </Link>
        </p>
      </div>

      <Modal
        open={confirmOpen}
        onClose={() => (excluding ? null : setConfirmOpen(false))}
        title="Confirmer l’auto-exclusion"
      >
        <p className={styles.confirmText}>
          Vous êtes sur le point de verrouiller votre compte pour{' '}
          <b>{EXCLUSION_PERIODS.find((p) => p.value === period)?.label || 'la période choisie'}</b>. Pendant
          cette période, vous ne pourrez ni déposer ni miser, et ce choix{' '}
          <b>ne pourra pas être annulé</b>.
        </p>
        <div className={styles.confirmActions}>
          <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={excluding}>
            Annuler
          </Button>
          <Button variant="danger" onClick={confirmExclude} loading={excluding}>
            Confirmer
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function LimitField({ index, label, unit, value, onChange, preview }) {
  return (
    <label className={styles.field}>
      <span className={styles.fieldHead}>
        <span className={styles.fieldIndex}>{index}</span>
        <span className={styles.fieldLabel}>{label}</span>
      </span>
      <span className={styles.fieldControl}>
        <input
          className={styles.fieldInput}
          type="text"
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="—"
          aria-label={label}
        />
        <span className={styles.fieldUnit}>{unit}</span>
      </span>
      <span className={styles.fieldPreview}>{preview || 'Aucune limite définie'}</span>
    </label>
  );
}
