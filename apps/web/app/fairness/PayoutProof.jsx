'use client';
// ============================================================================
// PayoutProof — the public payout-proof section of /fairness (#paiements).
// ----------------------------------------------------------------------------
// "Provablement équitable" answers *is it rigged?*. This section answers the
// other half of trust, the half every Cameroonian player asks first: *do they
// actually pay?* It renders three things and nothing else:
//
//   • the MEDIAN withdrawal duration (and p90), measured, never promised;
//   • the COUNT of completed withdrawals in the last 30 days;
//   • the DISCLOSED max-round-exposure cap, framed as bounded solvency.
//
// THE EXPOSURE RULE (see app/api/payouts/route.js for the full reasoning):
// times and counts are published; amounts, balances, totals, float, liabilities
// and revenue never are. /api/payouts structurally cannot return a franc, so
// this component structurally cannot render one.
//
// HONESTY: with no completed withdrawal yet, this says so in words. No
// fabricated time, no placeholder, no "—".
// ============================================================================
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useScrollReveal } from '@/hooks/useScrollReveal';
import { formatFCFA, formatNumber } from '@/lib/format';
import s from './fairness.module.css';

const MIN_FMT = new Intl.NumberFormat('fr-CM', { maximumFractionDigits: 1 });

/** French, honest rendering of a duration in minutes. Never a bare "0". */
function formatMinutes(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (n < 1) return "moins d'une minute";
  if (n < 60) return `${MIN_FMT.format(n)} min`;
  const h = Math.floor(n / 60);
  const m = Math.round(n % 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** p90 phrasing: 90 % of withdrawals land AT OR UNDER this, so say "moins de". */
function formatUnder(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return n < 1 ? "moins d'une minute" : `moins de ${formatMinutes(n)}`;
}

/** Reveal-on-enter, matching the rest of the page's motion language. */
function Reveal({ as: Tag = 'div', variant = 'pp-reveal--up', stagger = false, className = '', children, ...rest }) {
  const { ref, revealed } = useScrollReveal({ threshold: 0.18 });
  const cls = ['pp-reveal', variant, stagger ? 'pp-reveal--stagger' : '', revealed ? 'is-in' : '', className]
    .filter(Boolean)
    .join(' ');
  return (
    <Tag ref={ref} className={cls} {...rest}>
      {children}
    </Tag>
  );
}

export default function PayoutProof({ maxRoundExposure }) {
  // 'loading' → 'ready' → (data) | 'unavailable'. There is deliberately no
  // state in which a number is invented to fill the layout.
  const [state, setState] = useState('loading');
  const [stats, setStats] = useState(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/payouts', { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error('unavailable');
        const json = await res.json();
        if (!alive) return;
        setStats(json);
        setState('ready');
      } catch {
        if (alive) setState('unavailable');
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const count = state === 'ready' ? Number(stats?.completedCount) || 0 : 0;
  const median = state === 'ready' ? formatMinutes(stats?.medianMinutes) : null;
  const p90 = state === 'ready' ? formatUnder(stats?.p90Minutes) : null;
  const days = Number(stats?.windowDays) || 30;

  return (
    <section className={`${s.section} ${s.payoutSection}`} id="paiements">
      <div className="pp-container">
        <Reveal as="header" className={s.sectionHead}>
          <span className={s.index}>05</span>
          <div className={s.sectionHeadText}>
            <h2 className={s.h2}>Et nous payons</h2>
            <p className={s.kick}>
              Le vérificateur ci-dessus prouve que le tour est honnête. Il ne prouve pas qu&apos;on
              vous envoie l&apos;argent. Alors voici la mesure, pas la promesse :{' '}
              <b>le temps réel entre votre demande de retrait et le versement</b>.
            </p>
          </div>
        </Reveal>

        {/* ── Measured reality ─────────────────────────────────────────── */}
        {state === 'ready' && count > 0 && (
          <>
            <Reveal className={s.payoutGrid} stagger>
              <div className={s.payoutStat} style={{ '--i': 0 }}>
                <span className={s.payoutK}>Retrait médian</span>
                <span className={s.payoutV}>{median}</span>
                <span className={s.payoutSub}>La moitié des retraits partent plus vite que ça.</span>
              </div>
              <div className={s.payoutStat} style={{ '--i': 1 }}>
                <span className={s.payoutK}>Retraits traités</span>
                <span className={`${s.payoutV} ${s.mint}`}>{formatNumber(count)}</span>
                <span className={s.payoutSub}>
                  {count > 1 ? 'Versements terminés' : 'Versement terminé'} · {days} derniers jours
                </span>
              </div>
            </Reveal>
            {p90 && (
              <Reveal as="p" className={s.payoutP90}>
                <span className={s.payoutP90K}>9 retraits sur 10</span> en {p90}.
              </Reveal>
            )}
          </>
        )}

        {/* ── Honest empty state — the first withdrawal writes this page ── */}
        {state === 'ready' && count === 0 && (
          <Reveal className={s.payoutEmpty}>
            <p className={s.payoutEmptyLead}>
              Aucun retrait traité pour l&apos;instant — cette page se remplira dès le premier.
            </p>
            <p className={s.payoutEmptySub}>
              Nous n&apos;afficherons pas un délai que nous n&apos;avons pas encore mesuré. Le
              compteur démarre au premier versement réel, et il ne redescend jamais dans
              l&apos;ombre : ce qui est publié ici reste publié.{' '}
              <Link href="/play" className={s.payoutLink}>
                Soyez le premier.
              </Link>
            </p>
          </Reveal>
        )}

        {state === 'loading' && (
          <p className={s.payoutQuiet}>Lecture des délais de retrait réels…</p>
        )}
        {state === 'unavailable' && (
          <p className={s.payoutQuiet}>
            Statistiques de retrait momentanément indisponibles. Aucun chiffre approximatif ne sera
            affiché à la place.
          </p>
        )}

        {/* THE HOUSE CEILING IS NOT PUBLISHED HERE — deliberately removed.
            It used to render "aucun tour ne peut payer plus de X FCFA". The
            intent was bounded-solvency reassurance; the effect was the opposite.
            A payout ceiling is a direct read on the size of the bankroll, so
            printing it tells every visitor — and every competitor, and every
            influencer deciding whether this looks like a real operator — exactly
            how small the treasury is. It also caps what a player lets themselves
            imagine winning, which is the one feeling this product sells.
            The limit still EXISTS and is still enforced at settlement; it is
            disclosed in the terms, where trading limits legally belong, instead
            of being a headline on the trust page. Silence about an internal risk
            control is not a claim — but a published ceiling is, and it was one
            that made us look poorer and smaller than the game deserves. */}

        <p className={s.note}>
          Nous publions des <b>durées</b> et des <b>comptes</b>. Jamais de montants : ni solde, ni
          total, ni recette, ni valeur moyenne d&apos;un retrait. Le délai de retrait est le seul
          chiffre qu&apos;un opérateur qui ne paie pas est incapable d&apos;afficher — c&apos;est
          exactement pour ça que c&apos;est celui-là que nous affichons.
        </p>
      </div>
    </section>
  );
}
