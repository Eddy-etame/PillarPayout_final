'use client';
// ============================================================================
// /profile/ambassador — LE TABLEAU DE BORD AMBASSADEUR
//
// C'est le moteur de distribution, pas une page de plus : c'est ici qu'un
// ambassadeur payé, un ami ou une campagne pub cesse d'être une dépense
// invisible et devient un chiffre. Le tunnel, dans l'ordre où l'argent le
// parcourt : CLIC → INSCRIPTION → JOUEUR (>= 1 mise réelle) → TOTAL MISÉ → GAINS.
//
// Trois règles tenues sans exception :
//   1. ZÉRO HONNÊTE. Aucun chiffre n'est estimé, inventé ni arrondi. Un compteur
//      à zéro s'affiche à zéro, avec un état vide qui donne envie d'agir. Le seul
//      montant projeté ("jusqu'à …") est étiqueté comme tel et n'entre dans
//      aucun total.
//   2. RIEN N'EST CALCULÉ ICI. Tous les nombres viennent de GET /api/referral,
//      calculé côté serveur à partir du jeton d'authentification. Ce composant
//      ne connaît ni identité, ni montant : il affiche.
//   3. LE PAIEMENT EST EXPLIQUÉ AVANT D'ÊTRE CONTESTÉ. La section « Quand
//      suis-je payé ? » énonce la mise minimale, le délai anti-fraude et ce qui
//      annule une récompense — en français simple, avec les vrais montants.
//
// Le partage est pensé WhatsApp d'abord : c'est le canal réel du marché.
// ============================================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { getSupabase } from '@/lib/supabase/client';
import { Badge, Spinner, useToast } from '@/components/ui';
import { formatFCFA, formatNumber } from '@/lib/format';
import { Reveal, CountUp, ScrollProgress } from '@/components/motion/Reveal';
import { track } from '@/lib/analytics';
import styles from './ambassador.module.css';

const STATUS = {
  pending: { label: 'En attente', tone: 'default' },
  qualified: { label: 'Qualifié', tone: 'gold' },
  paid: { label: 'Versé', tone: 'mint' },
};

function dateFR(d) {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('fr-CM', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return '—';
  }
}
function dateTimeFR(d) {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('fr-CM', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}
/** « dans 2 jours » / « dans 5 h » — pour le compte à rebours du versement. */
function untilFR(d) {
  if (!d) return null;
  const ms = new Date(d).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const h = Math.ceil(ms / 3.6e6);
  if (h < 24) return `dans ${h} h`;
  const days = Math.ceil(h / 24);
  return `dans ${days} jour${days > 1 ? 's' : ''}`;
}
/** Taux affiché seulement s'il a un dénominateur. null → « — », jamais « 0 % ». */
function pct(ratio) {
  if (ratio == null) return null;
  const v = ratio * 100;
  return `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)} %`;
}

export default function AmbassadorPage() {
  const { user, profile, session, loading: authLoading } = useAuth();
  const toast = useToast();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [origin, setOrigin] = useState('');
  const [canShare, setCanShare] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setOrigin(window.location.origin);
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  // Le tableau de bord vient d'UN seul appel serveur, authentifié par le jeton
  // de session. Aucun identifiant n'est envoyé depuis le client.
  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb || !user) {
      setLoading(false);
      return;
    }
    try {
      const { data: s } = await sb.auth.getSession();
      const token = s?.session?.access_token;
      if (!token) {
        setLoading(false);
        return;
      }
      const res = await fetch('/api/referral', { headers: { authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ok) {
        setData(body);
        setFailed(false);
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (authLoading) return;
    setLoading(true);
    load();
  }, [authLoading, load, session?.access_token]);

  // --- Le lien de partage ---------------------------------------------------
  // Le serveur fournit le chemin canonique (/r/<code>) ; on le préfixe de
  // l'origine réelle quand NEXT_PUBLIC_SITE_URL n'est pas défini (dev, preview).
  const code = data?.ambassador?.referralCode || profile?.referral_code || '';
  const link = useMemo(() => {
    const path = data?.ambassador?.referralPath || (code ? `/r/${code}` : '');
    if (!path) return '';
    return data?.ambassador?.referralLink || (origin ? `${origin}${path}` : '');
  }, [data, code, origin]);

  const message = useMemo(
    () =>
      link
        ? `Salut ! Je joue sur PillarPayout : la tour monte, tu encaisses avant qu'elle s'effondre. Chaque tour est vérifiable, et les dépôts/retraits passent par MoMo et Orange Money.\n\nOuvre mon lien pour commencer : ${link}`
        : '',
    [link]
  );
  const waHref = message ? `https://wa.me/?text=${encodeURIComponent(message)}` : '';

  const copy = async (text, msg, event) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success(msg);
      track(event, { has_code: !!code });
    } catch {
      toast.error('Copie impossible');
    }
  };

  const nativeShare = async () => {
    if (!link) return;
    try {
      await navigator.share({ title: 'PillarPayout', text: message, url: link });
      track('referral_share_native', { has_code: !!code });
    } catch {
      /* partage annulé */
    }
  };

  // --- États bloquants ------------------------------------------------------
  if (authLoading || (loading && user)) {
    return (
      <main className={`pp-container ${styles.page}`}>
        <div className={styles.center}>
          <Spinner size="lg" />
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className={`pp-container ${styles.page}`}>
        <div className={styles.gate}>
          <span className="pp-eyebrow">Parrainage</span>
          <h1 className={styles.h1}>
            Votre lien.
            <br />
            Vos filleuls.
          </h1>
          <p className="pp-muted">
            Connectez-vous pour retrouver votre code de parrainage, votre lien de partage et vos
            chiffres réels.
          </p>
          <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--lg">
            Connexion
          </Link>
        </div>
      </main>
    );
  }

  const isAmb = !!(data?.ambassador?.isAmbassador ?? profile?.is_ambassador);
  const f = data?.funnel || {
    clicks: 0,
    clicksTracked: true,
    signups: 0,
    players: 0,
    totalWagered: 0,
    clickToSignup: null,
    signupToPlayer: null,
  };
  const e = data?.earnings || {
    pendingCount: 0,
    pendingPotential: 0,
    qualifiedCount: 0,
    qualifiedAmount: 0,
    payableNowCount: 0,
    lockedCount: 0,
    nextUnlockAt: null,
    paidCount: 0,
    paidAmount: 0,
    underReviewCount: 0,
  };
  const rules = data?.rules || {};
  const filleuls = data?.filleuls || [];
  const campaigns = data?.campaigns || [];
  const nothingYet = !f.clicks && !f.signups;

  return (
    <main className={`pp-container ${styles.page}`}>
      <ScrollProgress />
      <div className={styles.shell}>
        {/* 00 · Masthead ---------------------------------------------------- */}
        <header className={styles.masthead}>
          <Link href="/profile" className={styles.back}>
            ← Profil
          </Link>
          <Reveal as="span" className="pp-eyebrow">
            {isAmb ? 'Programme ambassadeur' : 'Parrainage'}
          </Reveal>
          <Reveal as="h1" variant="up" delay={70} className={styles.h1}>
            Partagez.
            <br />
            Ils jouent. <em>Vous gagnez.</em>
          </Reveal>
          <Reveal as="div" delay={140} className={styles.badgeRow}>
            {isAmb && (
              <Badge tone="gold" dot>
                Ambassadeur
              </Badge>
            )}
            <Badge tone="default">{data?.ambassador?.username || profile?.username || 'Joueur'}</Badge>
          </Reveal>
        </header>

        {failed && (
          <p className={styles.warn}>
            Vos chiffres n’ont pas pu être chargés. Rien n’est perdu — réessayez dans un instant.{' '}
            <button type="button" className={styles.linkBtn} onClick={load}>
              Réessayer
            </button>
          </p>
        )}

        {/* 01 · Le lien ----------------------------------------------------- */}
        <section className={styles.sec}>
          <SecHead index="01" title="Votre lien." sub="Un tap pour l’envoyer. Il compte chaque visite." />

          <div className={styles.shareWrap}>
            <div className={styles.shareLeft}>
              <span className={styles.fieldLabel}>Votre code</span>
              <button
                type="button"
                className={styles.codeBox}
                onClick={() => copy(code, 'Code copié !', 'referral_copy_code')}
                disabled={!code}
                aria-label="Copier votre code de parrainage"
              >
                <span className={styles.codeVal}>{code || '—'}</span>
                <span className={styles.copyHint}>COPIER</span>
              </button>
              {link ? (
                <button
                  type="button"
                  className={styles.linkLine}
                  onClick={() => copy(link, 'Lien copié !', 'referral_copy_link')}
                  aria-label="Copier le lien de parrainage"
                >
                  {link}
                </button>
              ) : (
                <p className={styles.muted}>Votre lien apparaîtra ici dès que votre code sera généré.</p>
              )}
            </div>

            <div className={styles.shareActions}>
              <a
                className={`pp-btn pp-btn--gold pp-btn--lg ${styles.wa}`}
                href={waHref || undefined}
                target="_blank"
                rel="noopener noreferrer"
                aria-disabled={!waHref}
                onClick={() => track('referral_share_whatsapp', { has_code: !!code })}
              >
                <WhatsAppGlyph />
                Partager sur WhatsApp
              </a>
              <div className={styles.shareRow}>
                <button
                  type="button"
                  className="pp-btn pp-btn--ghost"
                  onClick={() => copy(link, 'Lien copié !', 'referral_copy_link')}
                  disabled={!link}
                >
                  Copier le lien
                </button>
                <button
                  type="button"
                  className="pp-btn pp-btn--ghost"
                  onClick={() => copy(message, 'Message copié !', 'referral_copy_message')}
                  disabled={!message}
                >
                  Copier le message
                </button>
                {canShare && (
                  <button type="button" className="pp-btn pp-btn--ghost" onClick={nativeShare} disabled={!link}>
                    Autres applis
                  </button>
                )}
              </div>
              <p className={styles.shareNote}>
                Le message part déjà écrit. Vous pouvez le modifier avant d’envoyer.
              </p>
            </div>
          </div>
        </section>

        {/* 02 · Le tunnel --------------------------------------------------- */}
        <section className={styles.sec}>
          <SecHead
            index="02"
            title="Vos chiffres."
            sub="Ce que votre lien a réellement produit. Rien n’est estimé."
          />

          <Reveal as="div" variant="stagger" className={styles.funnel}>
            <Fig
              i={0}
              label="Clics"
              value={<CountUp value={f.clicks} format={formatNumber} />}
              note={
                f.clicksTracked
                  ? f.clicks
                    ? 'Visites uniques sur votre lien'
                    : 'Personne n’a encore ouvert le lien'
                  : 'Suivi en cours d’activation'
              }
            />
            <Fig
              i={1}
              label="Inscriptions"
              value={<CountUp value={f.signups} format={formatNumber} />}
              note={
                f.clickToSignup != null
                  ? `${pct(f.clickToSignup)} des clics`
                  : f.signups
                  ? 'Comptes créés avec votre code'
                  : 'Aucune inscription pour l’instant'
              }
            />
            <Fig
              i={2}
              label="Devenus joueurs"
              tone="gold"
              value={<CountUp value={f.players} format={formatNumber} />}
              note={
                f.signupToPlayer != null
                  ? `${pct(f.signupToPlayer)} des inscrits · au moins 1 mise réelle`
                  : 'Au moins 1 mise réelle'
              }
            />
            <Fig
              i={3}
              label="Total misé"
              tone="win"
              money
              value={<CountUp value={f.totalWagered} format={formatFCFA} />}
              note="Cumul des mises réelles de vos filleuls"
            />
            {!isAmb && (
              <Fig
                i={4}
                label="Gains versés"
                tone="win"
                money
                value={<CountUp value={e.paidAmount} format={formatFCFA} />}
                note={e.paidCount ? `${formatNumber(e.paidCount)} récompense(s)` : 'Rien encore versé'}
              />
            )}
          </Reveal>

          {nothingYet && (
            <div className={styles.emptyBig}>
              <p className={styles.emptyTitle}>Tout est à zéro — et c’est normal.</p>
              <p className={styles.emptyBody}>
                Personne n’a encore ouvert votre lien. Envoyez-le à cinq personnes qui aiment jouer :
                c’est le seul geste qui fait bouger cette page.
              </p>
              {waHref && (
                <a
                  className="pp-btn pp-btn--gold"
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => track('referral_share_whatsapp', { from: 'empty_state' })}
                >
                  <WhatsAppGlyph />
                  Envoyer sur WhatsApp
                </a>
              )}
            </div>
          )}

          {campaigns.length > 0 && (
            <div className={styles.campaigns}>
              <div className={styles.campHead}>Par campagne</div>
              {campaigns.map((c) => (
                <div key={c.name} className={styles.campRow}>
                  <span className={styles.campName}>{c.name}</span>
                  <span className={styles.campVal}>{formatNumber(c.clicks)} clics</span>
                  <span className={styles.campVal}>{formatNumber(c.signups)} inscrits</span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 03 · Les gains (palier ambassadeur) ------------------------------- */}
        {isAmb && (
          <section className={styles.sec}>
            <SecHead
              index="03"
              title="Vos gains."
              sub="Trois états, un seul est déjà de l’argent sur votre solde."
            />

            <Reveal as="div" variant="stagger" className={styles.earnGrid}>
              <div className={styles.earn} style={{ '--i': 0 }}>
                <span className={styles.earnState}>En attente</span>
                <span className={styles.earnNum}>{formatNumber(e.pendingCount)}</span>
                <span className={styles.earnUnit}>filleul(s)</span>
                <p className={styles.earnNote}>
                  Inscrits, mais ils n’ont pas encore atteint {rules.minWagerFormatted || '—'} de mises.
                  {e.pendingCount > 0 && (
                    <>
                      {' '}
                      Rapporterait <b>jusqu’à {e.pendingPotentialFormatted}</b> — projection, pas un
                      gain acquis.
                    </>
                  )}
                </p>
              </div>

              <div className={`${styles.earn} ${styles.earnGold}`} style={{ '--i': 1 }}>
                <span className={styles.earnState}>Qualifié</span>
                <span className={styles.earnNum}>{formatFCFA(e.qualifiedAmount)}</span>
                <span className={styles.earnUnit}>acquis, en attente de versement</span>
                <p className={styles.earnNote}>
                  {e.qualifiedCount === 0
                    ? 'Aucune récompense qualifiée pour l’instant.'
                    : e.lockedCount > 0
                    ? `${formatNumber(e.lockedCount)} en délai de sécurité${
                        e.nextUnlockAt ? ` — prochain versement ${untilFR(e.nextUnlockAt) || 'imminent'}` : ''
                      }.`
                    : 'Versement au prochain passage automatique.'}
                </p>
              </div>

              <div className={`${styles.earn} ${styles.earnPaid}`} style={{ '--i': 2 }}>
                <span className={styles.earnState}>Versé</span>
                <span className={styles.earnNum}>{formatFCFA(e.paidAmount)}</span>
                <span className={styles.earnUnit}>crédité sur votre solde</span>
                <p className={styles.earnNote}>
                  {e.paidCount
                    ? `${formatNumber(e.paidCount)} récompense(s) déjà versée(s).`
                    : 'Rien encore versé.'}
                </p>
              </div>
            </Reveal>

            {e.underReviewCount > 0 && (
              <p className={styles.review}>
                {formatNumber(e.underReviewCount)} parrainage(s) en vérification. Un parrainage est
                vérifié quand plusieurs comptes partagent le même appareil ou la même connexion. Il
                n’est pas versé automatiquement tant que la vérification n’est pas levée.
              </p>
            )}
          </section>
        )}

        {/* 04 · Quand suis-je payé ? ---------------------------------------- */}
        <section className={styles.sec}>
          <SecHead
            index={isAmb ? '04' : '03'}
            title="Quand suis-je payé ?"
            sub="Écrit noir sur blanc, avant que la question se pose."
          />
          <ol className={styles.steps}>
            <li className={styles.step}>
              <span className={styles.stepNum}>1</span>
              <div>
                <b>Il s’inscrit avec votre lien.</b>
                <p>
                  Le parrainage passe en <i>En attente</i>. À ce stade vous ne gagnez rien : une
                  inscription seule ne vaut rien, et c’est voulu.
                </p>
              </div>
            </li>
            <li className={styles.step}>
              <span className={styles.stepNum}>2</span>
              <div>
                <b>Il mise {rules.minWagerFormatted || '—'} en argent réel.</b>
                <p>
                  Le parrainage passe en <i>Qualifié</i> et {rules.bonusFormatted || '—'} vous sont
                  acquis. Le compte est cumulatif : plusieurs petites mises comptent aussi.
                </p>
              </div>
            </li>
            <li className={styles.step}>
              <span className={styles.stepNum}>3</span>
              <div>
                <b>{rules.payoutDelayHours ?? '—'} h plus tard, c’est versé.</b>
                <p>
                  Ce délai de sécurité laisse le temps de détecter une fraude ou un dépôt annulé.
                  Ensuite le montant arrive automatiquement sur votre solde — aucune demande à faire.
                </p>
              </div>
            </li>
          </ol>

          <div className={styles.rulesOut}>
            <div className={styles.rulesOutHead}>Ce qui annule une récompense</div>
            <ul>
              <li>Vous parrainer vous-même, avec un second compte.</li>
              <li>Plusieurs comptes créés depuis le même téléphone.</li>
              <li>Un filleul qui ne mise jamais d’argent réel : la récompense reste en attente.</li>
            </ul>
            <p className={styles.rulesOutNote}>
              Ces contrôles tournent côté serveur. Ils protègent le programme — donc ce que touchent
              les ambassadeurs qui jouent le jeu.
            </p>
          </div>
        </section>

        {/* 05 · Vos filleuls ------------------------------------------------ */}
        <section className={styles.sec}>
          <SecHead
            index={isAmb ? '05' : '04'}
            title="Vos filleuls."
            sub={
              filleuls.length
                ? 'Où en est chacun, et donc où en est votre récompense.'
                : 'La liste se remplira dès la première inscription.'
            }
          />

          {filleuls.length ? (
            <ul className={styles.list}>
              {filleuls.map((x) => {
                const st = STATUS[x.status] || STATUS.pending;
                return (
                  <li key={x.id} className={styles.row}>
                    <div className={styles.rowTop}>
                      <span className={styles.rowName}>{x.name}</span>
                      <Badge tone={x.underReview ? 'default' : st.tone}>
                        {x.underReview ? 'En vérification' : st.label}
                      </Badge>
                    </div>
                    <div className={styles.rowMeta}>
                      <span>Inscrit le {dateFR(x.joinedAt)}</span>
                      {x.status === 'paid' && x.paidAt && <span>Versé le {dateTimeFR(x.paidAt)}</span>}
                      {x.status === 'qualified' && x.unlockAt && (
                        <span>
                          {x.payable ? 'Versement imminent' : `Versement ${untilFR(x.unlockAt) || 'imminent'}`}
                        </span>
                      )}
                    </div>

                    {x.status === 'pending' ? (
                      <div className={styles.progress}>
                        <div className={styles.track}>
                          <div className={styles.fill} style={{ width: `${Math.round(x.ratio * 100)}%` }} />
                        </div>
                        <span className={styles.progressLabel}>
                          {formatFCFA(x.wagered)} misés sur {formatFCFA(x.required)} —{' '}
                          {x.remaining > 0
                            ? `il reste ${formatFCFA(x.remaining)} pour débloquer`
                            : 'seuil atteint, qualification imminente'}
                        </span>
                      </div>
                    ) : (
                      <div className={styles.rowReward}>
                        {formatFCFA(x.reward)}
                        <span>{x.status === 'paid' ? 'versés' : 'acquis'}</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className={styles.emptyBig}>
              <p className={styles.emptyTitle}>Aucun filleul pour l’instant.</p>
              <p className={styles.emptyBody}>
                Dès qu’une personne s’inscrit avec votre lien, elle apparaît ici — avec sa progression
                vers les {rules.minWagerFormatted || '—'} qui déclenchent votre récompense.
              </p>
            </div>
          )}
        </section>

        {/* 06 · Devenir ambassadeur (non-ambassadeurs) ----------------------- */}
        {!isAmb && (
          <section className={styles.sec}>
            <SecHead index="05" title="Devenir ambassadeur." sub="Le palier au-dessus du parrainage simple." />
            <div className={styles.promo}>
              <p>
                Les ambassadeurs sont rémunérés pour amener des joueurs et disposent d’un suivi
                détaillé de leurs gains — en attente, qualifiés, versés. Le programme s’ouvre aux
                joueurs qui parrainent régulièrement.
              </p>
              <Link href="/support" className="pp-btn pp-btn--ghost">
                Nous contacter
              </Link>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ atomes */
function SecHead({ index, title, sub }) {
  return (
    <Reveal as="div" variant="up" className={styles.secHead}>
      <span className={styles.secIndex}>{index}</span>
      <div>
        <h2 className={styles.secTitle}>{title}</h2>
        {sub && <p className={styles.secSub}>{sub}</p>}
      </div>
    </Reveal>
  );
}

function Fig({ label, value, note, tone, money, i = 0 }) {
  const cls = [styles.figNum, money ? styles.figMoney : '', tone ? styles[tone] : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={styles.fig} style={{ '--i': i }}>
      <span className={styles.figLabel}>{label}</span>
      <span className={cls}>{value}</span>
      {note && <span className={styles.figNote}>{note}</span>}
    </div>
  );
}

function WhatsAppGlyph() {
  return (
    <svg className={styles.waGlyph} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Zm0 18.15h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24 2.2 0 4.27.86 5.83 2.42a8.19 8.19 0 0 1 2.41 5.83c0 4.54-3.7 8.23-8.24 8.23Zm4.52-6.17c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.16.24-.64.8-.79.97-.14.16-.29.18-.54.06-.25-.13-1.05-.39-1.99-1.23-.74-.65-1.23-1.46-1.38-1.71-.14-.25-.01-.38.11-.5.11-.11.25-.29.37-.43.12-.15.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.4-.42-.56-.43h-.47c-.17 0-.43.06-.66.31-.22.25-.87.85-.87 2.07 0 1.22.89 2.4 1.02 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.1-.23-.16-.48-.29Z"
      />
    </svg>
  );
}
