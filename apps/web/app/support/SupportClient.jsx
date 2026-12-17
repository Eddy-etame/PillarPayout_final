'use client';
// Support & FAQ — AURUM. Ports the legacy contact form (name/email/message ->
// POST /support/contact) and surrounds it with a real, verifiable help centre:
// how to play, provably-fair, deposits/withdrawals, account & contact.
import { useMemo, useState } from 'react';
import { Button, Input, Badge, useToast } from '@/components/ui';
import { formatFCFA } from '@/lib/format';
import styles from './support.module.css';

// Each server answer gets its own honest sentence. The old form posted to
// http://localhost:3001 — never reachable in production — and then told every
// visitor to "check their connection".
const SUPPORT_ERRORS = {
  invalid_name: 'Indiquez votre nom (80 caractères maximum).',
  invalid_email: 'Cette adresse e-mail ne semble pas valide.',
  invalid_message: 'Votre message doit faire entre 5 et 4 000 caractères.',
  rate_limited: 'Plusieurs messages viennent d’être envoyés depuis cette connexion. Réessayez dans quelques minutes.',
  support_unavailable: 'Le formulaire de contact n’est pas encore ouvert. Réessayez un peu plus tard.',
};

const MIN_BET = 100;
const MAX_BET = 100000;

// FAQ content — grounded in the real engine (provably-fair server-seed commit,
// 100–100 000 FCFA limits, Mobile Money rails). French-first for the CM market.
const CATEGORIES = [
  {
    value: 'play',
    label: 'Comment jouer',
    faqs: [
      {
        q: 'Comment fonctionne PillarPayout ?',
        a: (
          <>
            Le pilier s’élève et le multiplicateur grimpe en temps réel. Encaissez{' '}
            <strong>avant l’effondrement</strong> pour remporter votre mise multipliée. Si le pilier
            s’effondre avant votre encaissement, la mise du tour est perdue.
          </>
        ),
      },
      {
        q: 'Comment placer une mise ?',
        a: (
          <>
            Pendant la fenêtre de mise, choisissez un montant entre{' '}
            <strong>{formatFCFA(MIN_BET)}</strong> et <strong>{formatFCFA(MAX_BET)}</strong>, puis validez.
            Une seule mise active par tour.
          </>
        ),
      },
      {
        q: 'Qu’est-ce que l’encaissement automatique ?',
        a: (
          <>
            Définissez un multiplicateur cible (ex. <code>2.00×</code>) avant le départ : le système
            encaisse automatiquement dès que ce seuil est atteint, même si vous quittez l’écran.
          </>
        ),
      },
      {
        q: 'Quelle est la mise minimale et maximale ?',
        a: (
          <>
            De <strong>{formatFCFA(MIN_BET)}</strong> à <strong>{formatFCFA(MAX_BET)}</strong> par tour.
            Jouez toujours dans la limite de votre budget.
          </>
        ),
      },
    ],
  },
  {
    value: 'fair',
    label: 'Équité prouvable',
    faqs: [
      {
        q: 'Que veut dire « équité prouvable » ?',
        a: (
          <>
            Chaque tour repose sur une graine serveur (<code>server seed</code>) dont le{' '}
            <strong>hash est publié avant l’ouverture des mises</strong>. Le résultat est donc scellé
            avant que quiconque ne mise : ni le joueur ni la plateforme ne peuvent le modifier.
          </>
        ),
      },
      {
        q: 'Comment vérifier un tour ?',
        a: (
          <>
            Après le tour, la graine est révélée. Recalculez son <code>SHA-256</code> et comparez-le au
            hash affiché avant le tour : s’ils correspondent, le résultat n’a pas été altéré. La page{' '}
            <strong>Équité</strong> détaille chaque étape.
          </>
        ),
      },
      {
        q: 'Quel est l’avantage de la maison ?',
        a: (
          <>
            Il est <strong>transparent et déterministe</strong>, appliqué de la même façon à chaque tour.
            Aucun tour n’est truqué individuellement : le hash verrouille le résultat à l’avance.
          </>
        ),
      },
      {
        q: 'Le résultat peut-il changer après ma mise ?',
        a: (
          <>
            Non. Le hash est <strong>engagé avant les mises</strong>. Modifier le résultat casserait la
            vérification : la fraude est détectable par n’importe quel joueur.
          </>
        ),
      },
    ],
  },
  {
    value: 'wallet',
    label: 'Dépôts & Retraits',
    faqs: [
      {
        q: 'Comment déposer des fonds ?',
        a: (
          <>
            Par <strong>Mobile Money</strong> : MTN Mobile Money et Orange Money. Choisissez le montant,
            confirmez sur votre téléphone, et votre solde est crédité.
          </>
        ),
      },
      {
        q: 'Combien de temps prend un dépôt ?',
        a: (
          <>
            Les dépôts Mobile Money sont généralement <strong>quasi instantanés</strong> après
            confirmation de l’opérateur.
          </>
        ),
      },
      {
        q: 'Comment retirer mes gains ?',
        a: (
          <>
            Depuis votre <strong>Portefeuille</strong>, demandez un retrait vers votre compte Mobile Money.
            Le solde disponible est versé sur le numéro associé à votre compte.
          </>
        ),
      },
      {
        q: 'Quelle est la devise utilisée ?',
        a: (
          <>
            Tous les montants sont en <strong>FCFA (XAF)</strong>. D’éventuels frais de l’opérateur Mobile
            Money peuvent s’appliquer selon votre fournisseur.
          </>
        ),
      },
    ],
  },
  {
    value: 'account',
    label: 'Compte & Contact',
    faqs: [
      {
        q: 'Quel est l’âge minimum pour jouer ?',
        a: (
          <>
            PillarPayout est strictement réservé aux personnes de <strong>18 ans et plus</strong>. Jouez de
            manière responsable.
          </>
        ),
      },
      {
        q: 'Je veux fixer des limites de jeu.',
        a: (
          <>
            Le jeu doit rester un divertissement. Fixez-vous un budget avant de jouer et ne le dépassez
            jamais. Consultez la page <strong>Jeu responsable</strong> pour nos conseils et ressources d’aide.
          </>
        ),
      },
      {
        q: 'Comment contacter le support ?',
        a: (
          <>
            Utilisez le formulaire ci-contre : décrivez votre problème avec le plus de détails possible
            (numéro de tour, montant, capture d’écran). Nous répondons généralement{' '}
            <strong>sous 24 heures</strong>.
          </>
        ),
      },
    ],
  },
];

export default function SupportClient() {
  const toast = useToast();
  const [cat, setCat] = useState('play');

  // Legacy contact form state — preserved 1:1 (name / email / message).
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState(null); // { type: 'ok' | 'err', text }
  const [loading, setLoading] = useState(false);
  const [website, setWebsite] = useState(''); // honeypot — humans never see it

  const activeFaqs = useMemo(
    () => CATEGORIES.find((c) => c.value === cat)?.faqs ?? [],
    [cat]
  );

  const submit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setStatus(null);
    let res;
    try {
      res = await fetch('/api/support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, message, website }),
      });
    } catch {
      setStatus({ type: 'err', text: 'Connexion impossible — vérifiez votre réseau, puis réessayez.' });
      toast.error('Échec de l’envoi');
      setLoading(false);
      return;
    }
    try {
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j?.error || 'support_unavailable');
      }
      setStatus({
        type: 'ok',
        text: 'Message envoyé ! Notre équipe vous répondra très bientôt.',
      });
      toast.success('Message envoyé !');
      setName('');
      setEmail('');
      setMessage('');
    } catch (err) {
      setStatus({ type: 'err', text: SUPPORT_ERRORS[err?.message] || SUPPORT_ERRORS.support_unavailable });
      toast.error('Échec de l’envoi');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className={`pp-container ${styles.wrap}`}>
      {/* Hero */}
      <header className={styles.hero}>
        <span className={`pp-eyebrow ${styles.kicker}`}>Centre d’aide</span>
        <h1 className={styles.title}>
          Comment pouvons-nous vous aider ?
        </h1>
        <p className={styles.sub}>
          Réponses rapides sur le jeu, l’équité prouvable et les paiements Mobile Money. Vous ne
          trouvez pas ? Écrivez-nous, on répond sous 24 heures.
        </p>
        <div className={styles.trust}>
          <Badge tone="gold" dot>
            Équité prouvable
          </Badge>
          <Badge tone="mint">Paiements Mobile Money</Badge>
          <Badge>18+ · Jeu responsable</Badge>
        </div>
      </header>

      <div className={styles.grid}>
        {/* FAQ column */}
        <section aria-labelledby="faq-title">
          <p className={styles.colKicker}>FAQ</p>
          <div className={styles.colHead}>
            <h2 id="faq-title" className={styles.colTitle}>
              Questions fréquentes
            </h2>
          </div>

          <div className={styles.catNav} role="tablist" aria-label="Catégories d’aide">
            {CATEGORIES.map((c) => (
              <button
                key={c.value}
                role="tab"
                type="button"
                aria-selected={c.value === cat}
                className={`${styles.catBtn} ${c.value === cat ? styles.catActive : ''}`}
                onClick={() => setCat(c.value)}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className={styles.faqList}>
            {activeFaqs.map((f, i) => (
              <details key={`${cat}-${i}`} className={styles.item}>
                <summary className={styles.q}>
                  <span className={styles.qIndex} aria-hidden="true">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className={styles.qText}>{f.q}</span>
                  <span className={styles.chev} aria-hidden="true">
                    <svg width="14" height="9" viewBox="0 0 12 8" fill="none">
                      <path
                        d="M1 1l5 5 5-5"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                </summary>
                <div className={styles.a}>{f.a}</div>
              </details>
            ))}
          </div>

          <div className={styles.helpMore}>
            <span className={styles.helpMoreKicker}>Toujours bloqué ?</span>
            <p className={styles.helpMoreText}>
              Écrivez-nous depuis le formulaire — une réponse humaine sous 24 heures, numéro de tour
              et hash à l’appui.
            </p>
          </div>
        </section>

        {/* Contact column */}
        <aside className={styles.contactCol}>
          <p className={styles.colKicker}>Réponse &lt; 24h</p>
          <div className={styles.colHead}>
            <h2 className={styles.colTitle}>Nous contacter</h2>
          </div>

          <form className={styles.form} onSubmit={submit}>
            {/* honeypot: off-screen, out of the tab order, ignored by humans */}
            <input
              type="text"
              name="website"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              style={{ position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0, opacity: 0 }}
            />
              <Input
                label="Nom"
                placeholder="Votre nom"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                required
              />
              <Input
                label="E-mail"
                type="email"
                placeholder="vous@exemple.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
              <div className={styles.field}>
                <label className={styles.label} htmlFor="support-message">
                  Message
                </label>
                <textarea
                  id="support-message"
                  className={styles.textarea}
                  placeholder="Décrivez votre question ou problème (numéro de tour, montant, capture d’écran…)"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={6}
                  required
                />
              </div>

              {status && (
                <div
                  className={`${styles.status} ${status.type === 'ok' ? styles.statusOk : styles.statusErr}`}
                  role="status"
                  aria-live="polite"
                >
                  {status.text}
                </div>
              )}

              <Button type="submit" variant="gold" size="lg" block loading={loading}>
                {loading ? 'Envoi…' : 'Envoyer le message'}
              </Button>

              <p className={styles.note}>
                Pour les questions sur un tour précis, indiquez son numéro et son hash : cela nous permet
                de le vérifier immédiatement.
              </p>
          </form>

          <dl className={styles.spec}>
            <div className={styles.specRow}>
              <dt className={styles.specKey}>Mise min.</dt>
              <dd className={styles.specVal}>{formatFCFA(MIN_BET)}</dd>
            </div>
            <div className={styles.specRow}>
              <dt className={styles.specKey}>Réponse</dt>
              <dd className={`${styles.specVal} ${styles.specValMint}`}>&lt; 24h</dd>
            </div>
          </dl>
        </aside>
      </div>
    </main>
  );
}
